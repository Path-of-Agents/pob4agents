// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import zlib from "node:zlib";
import { Poe2ReferenceBundleDocSchema } from "../src/poe2db/l10n_overlay.js";
import { appendMissingTreeNodesToReferenceBundle } from "../src/poe2db/ssot_l10n_overlay.js";

const DATA_DIR = path.resolve(import.meta.dirname, "..", "..", "..", "..", "assets", "data");

describe("poe2db_reference Entwined Realities (#32905) radius and CN label", () => {
  it("ships Very Large Radius (1260) with official CN 纠缠实相 and never reverts via tree overlay", () => {
    const raw: unknown = JSON.parse(
      zlib
        .gunzipSync(fs.readFileSync(path.join(DATA_DIR, "poe2db_reference.json.gz")))
        .toString("utf8"),
    );
    const bundle = Poe2ReferenceBundleDocSchema.parse(raw);
    const entwined = bundle.entries.find((e) => e.slug === "asc_entwined_realities");
    assert.ok(entwined !== undefined, "missing asc_entwined_realities in poe2db_reference.json.gz");
    assert.equal(entwined.name, "Entwined Realities");
    assert.equal(entwined.nameZh, "纠缠实相");
    assert.ok(entwined.summary.includes("Very Large Radius"), entwined.summary);
    assert.ok(entwined.summary.includes("1260"), entwined.summary);
    assert.equal(entwined.summary.includes("Medium Radius"), false, entwined.summary);

    // Running appendMissingTreeNodesToReferenceBundle against a stale Medium Radius fixture
    // upgrades it from tree_1_0.lua.gz to Very Large Radius (1260) without modifying unrelated cards.
    const staleFixture = Poe2ReferenceBundleDocSchema.parse({
      schemaVersion: 1,
      patch: "1.0.0",
      entries: [
        {
          kind: "ascendancy",
          slug: "asc_entwined_realities",
          name: "Entwined Realities",
          nameZh: "纠缠实相",
          group: "Oracle",
          summary:
            "Non-Keystone Passive Skills in Medium Radius of allocated Keystone Passive Skills can be allocated without being connected to your tree",
          source: "pob2_tree_1_0",
        },
        {
          kind: "ascendancy",
          slug: "asc_predatory_instinct",
          name: "Predatory Instinct",
          nameZh: "掠食本能",
          group: "Amazon",
          summary: "Reveal Weaknesses on Rare and Unique Enemies.",
          source: "pob2_tree_1_0",
        },
      ],
    });
    const repaired = appendMissingTreeNodesToReferenceBundle(
      staleFixture,
      DATA_DIR,
      new Map(),
      new Map(),
      new Map(),
    );
    const updatedEntwined = repaired.bundle.entries.find(
      (e) => e.slug === "asc_entwined_realities",
    );
    const untouchedOther = repaired.bundle.entries.find((e) => e.slug === "asc_predatory_instinct");
    assert.ok(
      updatedEntwined?.summary.includes("Very Large Radius (1260)"),
      updatedEntwined?.summary,
    );
    assert.equal(
      updatedEntwined?.summary.includes("Medium Radius"),
      false,
      updatedEntwined?.summary,
    );
    assert.equal(untouchedOther?.summary, "Reveal Weaknesses on Rare and Unique Enemies.");
  });
});
