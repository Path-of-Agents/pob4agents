// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LeverEntry } from "@pob4agents/craft";
import { buildOmenCatalog, summarizeOmenCatalog } from "@pob4agents/craft";

function lever(overrides: Partial<LeverEntry> & Pick<LeverEntry, "leverId" | "name">): LeverEntry {
  return {
    category: "omen",
    isActiveDropInPatch: true,
    appliesToRarities: "rare",
    targetClasses: [],
    maxItemLevel: null,
    minModLevelFloor: null,
    omenSideConstraint: null,
    omenBossConstraint: null,
    forcedMods: {},
    description: "",
    ...overrides,
  };
}

const LEVERS: readonly LeverEntry[] = [
  lever({
    leverId: "omen_of_sinistral_exaltation",
    name: "Omen of Sinistral Exaltation",
    omenSideConstraint: "prefix",
  }),
  lever({ leverId: "omen_of_whittling", name: "Omen of Whittling" }),
  lever({ leverId: "omen_of_chance", name: "Omen of Chance" }),
  lever({ leverId: "omen_of_chaotic_rarity", name: "Omen of Chaotic Rarity" }),
  lever({ leverId: "omen_of_mystery", name: "Omen of Mystery" }),
  lever({ leverId: "exalted_orb", name: "Exalted Orb", category: "currency" }),
];

describe("craft omen catalogue", () => {
  it("lists omens only, marking modelled ones and giving every other a reason", () => {
    const catalog = buildOmenCatalog(LEVERS);
    assert.equal(catalog.length, 5);
    const byId = new Map(catalog.map((entry) => [entry.id, entry]));
    assert.equal(byId.get("omen_of_sinistral_exaltation")?.modelled, true);
    assert.equal(byId.get("omen_of_whittling")?.modelled, true);
    assert.equal(byId.get("omen_of_chance")?.modelled, false);
    assert.equal(byId.get("omen_of_chance")?.reason, "requires-orb-of-chance");
    assert.equal(byId.get("omen_of_chaotic_rarity")?.reason, "waystone-only");
    assert.equal(byId.get("omen_of_mystery")?.reason, "not-modelled");
    assert.equal(byId.has("exalted_orb"), false);
  });

  it("sorts by name and summarises the reasons", () => {
    const catalog = buildOmenCatalog(LEVERS);
    const names = catalog.map((entry) => entry.name);
    assert.deepEqual(
      names,
      [...names].sort((a, b) => a.localeCompare(b)),
    );
    const summary = summarizeOmenCatalog(catalog);
    assert.equal(summary.total, 5);
    assert.equal(summary.modelled, 2);
    assert.equal(summary.unmodelled, 3);
    assert.equal(summary.byReason["waystone-only"], 1);
    assert.equal(summary.byReason["not-modelled"], 1);
  });

  it("leaves the price null when no price book is supplied", () => {
    const catalog = buildOmenCatalog(LEVERS);
    assert.ok(catalog.every((entry) => entry.priceEx === null));
  });

  it("assigns waystone-only reason to Omen of Chaotic Effectiveness and preserves activeDrop=false", () => {
    const catalog = buildOmenCatalog([
      lever({
        leverId: "omen_of_chaotic_effectiveness",
        name: "Omen of Chaotic Effectiveness",
        isActiveDropInPatch: false,
      }),
    ]);
    assert.equal(catalog.length, 1);
    assert.equal(catalog[0]?.reason, "waystone-only");
    assert.equal(catalog[0]?.activeDrop, false);
  });
});
