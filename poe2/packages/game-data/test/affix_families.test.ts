// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  EMPTY_AFFIX_FAMILY_TABLE,
  findAffixDamageProfile,
  getAffixFamiliesForTag,
  getAffixFamilyElement,
  getAffixKind,
  getAffixSurvivalLine,
  isAffixFamilyComputable,
  listAffixFamilies,
  listAffixTags,
  parseAffixFamilies,
} from "../src/catalog/affix_families.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DATA_DIR = path.resolve(HERE, "../../../../assets/data");
const AFFIX_FAMILIES_PATH = path.join(ASSETS_DATA_DIR, "affix_families.json");

describe("SSOT affix_families.json", () => {
  const raw = fs.readFileSync(AFFIX_FAMILIES_PATH, "utf8");
  const table = parseAffixFamilies(raw);

  it("parses the shipped table with tags, families and profiles", () => {
    assert.equal(table.version, "1.0");
    assert.ok(listAffixTags(table).length >= 30, "expected the skill-tag table");
    assert.ok(listAffixFamilies(table).length >= 50, "expected the affix-family table");
    assert.ok(Object.keys(table.damageProfiles).length > 0, "expected damage profiles");
    assert.ok(table.survivalLine.families.length > 0, "expected a survival line");
  });

  it("gives every family an id, a line and a PoB2 computability flag", () => {
    for (const family of listAffixFamilies(table)) {
      assert.ok(family.id.length > 0, "family id must not be empty");
      assert.ok(
        family.line === "output" || family.line === "survival",
        `family ${family.id} has an unknown line '${family.line}'`,
      );
      assert.ok(
        family.pob2 === "computable" || family.pob2 === "declared_not_modeled",
        `family ${family.id} has an unknown pob2 flag '${family.pob2}'`,
      );
      assert.ok(family.match.length > 0, `family ${family.id} has no mod text to match`);
      for (const [lang, text] of family.match) {
        assert.ok(lang.length > 0, `family ${family.id} has an empty match language`);
        assert.ok(text.length > 0, `family ${family.id} has an empty match text`);
      }
    }
  });

  it("resolves a tag to its families and keeps the survival line separate", () => {
    const refs = getAffixFamiliesForTag(table, "physical");
    assert.ok(refs.length > 0, "the physical tag must map to families");
    for (const ref of refs) {
      assert.ok(table.families[ref.family] !== undefined, `dangling family ${ref.family}`);
      assert.ok(ref.weight === "core" || ref.weight === "secondary");
    }
    const survival = getAffixSurvivalLine(table);
    assert.ok(survival.length > 0);
    for (const ref of survival) {
      assert.ok(table.families[ref.family] !== undefined, `dangling survival family ${ref.family}`);
    }
  });

  it("reports the affix kind and the damage element of a family", () => {
    assert.equal(getAffixKind(table, "phys_inc"), "pref");
    assert.equal(getAffixFamilyElement(table, "phys_inc"), "physical");
    assert.equal(getAffixKind(table, "not_a_family"), null);
  });

  it("finds a damage profile by its tags", () => {
    const profile = findAffixDamageProfile(table, ["physical", "attack"]);
    assert.ok(profile !== null, "expected a physical-attack profile");
    assert.deepEqual(profile.tags, ["physical", "attack"]);
    assert.ok(profile.prefix.length > 0);
    assert.ok(profile.suffix.length > 0);
    assert.equal(findAffixDamageProfile(table, ["not", "real"]), null);
  });

  it("flags a family PoB2 cannot compute", () => {
    const unmodeled = listAffixFamilies(table).find(
      (family) => family.pob2 === "declared_not_modeled",
    );
    if (unmodeled !== undefined) {
      assert.equal(isAffixFamilyComputable(table, unmodeled.id), false);
    }
    assert.equal(isAffixFamilyComputable(table, "not_a_family"), false);
  });

  it("rejects a table that references a family it does not define", () => {
    const broken: Record<string, unknown> = JSON.parse(raw);
    broken.tag_map = { physical: [{ family: "does_not_exist", weight: "core" }] };
    assert.throws(() => parseAffixFamilies(broken), /unknown family 'does_not_exist'/);
  });

  it("rejects a malformed table instead of answering with garbage", () => {
    assert.throws(() => parseAffixFamilies({}), /'version' must be a non-empty string/);
    assert.throws(
      () => parseAffixFamilies({ version: "1.0", tags: {}, families: {}, tag_map: {} }),
      /'survival_line' must be an object/,
    );
  });

  it("exposes an empty table for a runtime without the bundle", () => {
    assert.deepEqual(listAffixFamilies(EMPTY_AFFIX_FAMILY_TABLE), []);
    assert.deepEqual(listAffixTags(EMPTY_AFFIX_FAMILY_TABLE), []);
    assert.deepEqual(getAffixSurvivalLine(EMPTY_AFFIX_FAMILY_TABLE), []);
  });
});
