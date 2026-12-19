// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { inspectItemText } from "@pob4agents/craft";
import { CraftOddsOutputSchema } from "@pob4agents/schema";
import { loadCraftEngine } from "../src/assets/data_loader.js";
import {
  formatInspectMarkdown,
  serializeInspectionReport,
} from "../src/cli/commands/craft/format.js";
import { captureCli } from "./support/cli.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DIR = path.join(POE2_ROOT, "assets");

describe("CLI item inspect formatting for Unique and unknown-side explicit modifiers", () => {
  const engine = loadCraftEngine({ assetsDir: ASSETS_DIR });

  it("renders Unique Belly of the Beast under Unique Modifiers with 0P / 0S and no rare-crafting not-in-base-pool warnings", () => {
    const belly = [
      "Rarity: UNIQUE",
      "Belly of the Beast",
      "Runemastered Explorer Armour",
      "Item Level: 78",
      "Implicits: 0",
      "107% increased Armour and Evasion",
      "+125 to maximum Life",
      "Life Recovery from Flasks can Overflow Maximum Life",
      "26 to 38 Physical Thorns damage",
      "+149 to Stun Threshold",
      "Life Recovery from Flasks is instant",
    ].join("\n");

    const rep = inspectItemText(belly, engine);
    const md = formatInspectMarkdown(rep);
    assert.equal(md.includes("Open slots: 0P / 0S"), true);
    assert.equal(md.includes("- Unique Modifiers:"), true);
    assert.equal(md.includes("- Prefixes:"), false);
    assert.equal(md.includes("- Suffixes:"), false);
    assert.equal(md.includes("[not-in-base-pool]"), false);
    assert.equal(md.includes("[T1 unknown]"), false);

    const serialized = serializeInspectionReport(rep);
    assert.equal(serialized.openPrefixes, 0);
    assert.equal(serialized.openSuffixes, 0);
    assert.equal(serialized.openTotal, 0);
    assert.ok(Array.isArray(serialized.unknownAffixes));
    assert.equal(serialized.unknownAffixes.length, 6);
  });

  it("surfaces total open slots and Unknown-side Modifiers honestly on a 2P/2S/1U Rare", () => {
    const fiveModRare = [
      "Rarity: RARE",
      "Vague Hammer",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      "Adds 3 to 143 Lightning Damage",
      "24% increased Attack Speed",
      "+4 to Level of all Melee Skills",
      "Grants +7 Phantom Mystery Power on Tuesday",
    ].join("\n");

    const rep = inspectItemText(fiveModRare, engine);
    const md = formatInspectMarkdown(rep);
    assert.equal(md.includes("Open slots: 0P / 0S (1 total open, 1 unknown-side)"), true);
    assert.equal(md.includes("- Unknown-side Modifiers:"), true);
    assert.equal(md.includes("- [unknown] Grants +7 Phantom Mystery Power on Tuesday"), true);

    const serialized = serializeInspectionReport(rep);
    assert.equal(serialized.openPrefixes, 0);
    assert.equal(serialized.openSuffixes, 0);
    assert.equal(serialized.openTotal, 1);
    assert.ok(Array.isArray(serialized.unknownAffixes));
    assert.equal(serialized.unknownAffixes.length, 1);
  });

  it("omits additive unknownAffixes and openTotal JSON keys when all affixes have known sides", () => {
    const cleanRare = [
      "Rarity: RARE",
      "Clean Mace",
      "Crown Mace",
      "Item Level: 82",
      "Implicits: 0",
      "Adds 13 to 24 Physical Damage",
      "+7 to Maximum Rage",
    ].join("\n");

    const rep = inspectItemText(cleanRare, engine);
    const serialized = serializeInspectionReport(rep);
    assert.equal("unknownAffixes" in serialized, false);
    assert.equal("openTotal" in serialized, false);
    assert.equal(serialized.openPrefixes, 2);
    assert.equal(serialized.openSuffixes, 2);
  });
});

describe("CLI craft odds unmeasured target disclosures", () => {
  let tmpRoot = "";
  const env = { POB2_OFFLINE: "1", POB2_NO_CHANGELOG_NOTICE: "1" } as const;

  before(() => {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pob2-craft-odds-unmeas-")));
  });

  after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("emits [UNMEASURED_TARGET_WEIGHT] warning in both text and --json when craft odds runs without --lever", async () => {
    const opts = { cwd: tmpRoot, runtimeDir: path.join(tmpRoot, "runtime"), env };
    const textRes = await captureCli(
      ["craft", "odds", "--base", "Crown Mace", "--want", "Maximum Rage"],
      opts,
    );
    assert.equal(textRes.code, 0, textRes.stderr);
    assert.equal(textRes.stdout.includes("[UNMEASURED_TARGET_WEIGHT]"), true, textRes.stdout);
    assert.equal(textRes.stdout.includes("weight=0"), true, textRes.stdout);

    const jsonRes = await captureCli(
      ["craft", "odds", "--base", "Crown Mace", "--want", "Maximum Rage", "--json"],
      opts,
    );
    assert.equal(jsonRes.code, 0, jsonRes.stderr);
    const rawJson: unknown = JSON.parse(jsonRes.stdout);
    const parsed = CraftOddsOutputSchema.parse(rawJson);
    assert.equal(parsed.actions.length, 0);
    assert.ok(parsed.warnings !== undefined && parsed.warnings.length > 0);
    assert.equal(
      parsed.warnings.some(
        (w) => w.includes("[UNMEASURED_TARGET_WEIGHT]") && w.includes("weight=0"),
      ),
      true,
    );

    const leverRes = await captureCli(
      ["craft", "odds", "--base", "Crown Mace", "--want", "Maximum Rage", "--lever", "Exalted Orb"],
      opts,
    );
    assert.equal(leverRes.code, 0, leverRes.stderr);
    assert.equal(leverRes.stdout.includes("confidence=unmeasured"), true, leverRes.stdout);
    assert.equal(leverRes.stdout.includes("target_weight_unmeasured"), true, leverRes.stdout);
  });
});
