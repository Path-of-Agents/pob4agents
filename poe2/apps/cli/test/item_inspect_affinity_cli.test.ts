// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { auditBuildAffinities } from "@pob4agents/analyzer";
import { inspectItemText } from "@pob4agents/craft";
import { loadAffinityCatalogAsset, loadCraftEngine } from "../src/assets/data_loader.js";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import {
  formatInspectMarkdown,
  serializeInspectionReport,
} from "../src/cli/commands/craft/format.js";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const POE2_ROOT = path.resolve(THIS_DIR, "..", "..", "..", "..");
const ASSETS_DIR = path.join(POE2_ROOT, "assets");

describe("CLI item inspect and audit formatting for Pale Sovereign's Demand Affinities", () => {
  it("formats Affinity mods without [T1 unknown] and attaches live build Affinity summary", () => {
    const engine = loadCraftEngine({ assetsDir: ASSETS_DIR });
    const affinityCatalog = loadAffinityCatalogAsset({ assetsDir: ASSETS_DIR });

    const paleRaw = [
      "Rarity: UNIQUE",
      "Pale Sovereign's Demand",
      "Diamond",
      "--------",
      "Item Level: 82",
      "--------",
      "Grants Lesser Molten Affinity",
      "Grants Greater Molten Affinity",
    ].join("\n");

    const rep = inspectItemText(paleRaw, engine, { affinityCatalog });
    const serialized = serializeInspectionReport(rep);
    assert.ok(Array.isArray(serialized.affinities));
    assert.equal(serialized.affinities.length, 2);

    const buildAudit = auditBuildAffinities({
      equippedItems: [
        {
          slotName: "Jewel 40415",
          itemName: "Pale Sovereign's Demand",
          baseName: "Diamond",
          rarity: "UNIQUE",
          type: "Jewel",
          rawText: paleRaw,
        },
        {
          slotName: "Helmet",
          itemName: "Flame Crown",
          baseName: "Greathelm",
          rarity: "RARE",
          type: "Helmet",
          rawText:
            "Rarity: RARE\nFlame Crown\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
        {
          slotName: "Body Armour",
          itemName: "Cinder Vest",
          baseName: "Plate",
          rarity: "RARE",
          type: "Body Armour",
          rawText:
            "Rarity: RARE\nCinder Vest\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
        {
          slotName: "Gloves",
          itemName: "Ash Mitts",
          baseName: "Gauntlets",
          rarity: "RARE",
          type: "Gloves",
          rawText:
            "Rarity: RARE\nAsh Mitts\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
        {
          slotName: "Boots",
          itemName: "Pyre Greaves",
          baseName: "Greaves",
          rarity: "RARE",
          type: "Boots",
          rawText:
            "Rarity: RARE\nPyre Greaves\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
        {
          slotName: "Ring 1",
          itemName: "Ruby Band",
          baseName: "Ruby Ring",
          rarity: "RARE",
          type: "Ring",
          rawText:
            "Rarity: RARE\nRuby Band\nImplicits: 0\n{tags:fire,resistance}+30% to Fire Resistance",
        },
      ],
      skillGroups: [
        {
          enabled: true,
          label: "Main",
          gems: [
            { enabled: true, nameSpec: "Rakiata's Flow", skillId: "SupportRakiatasFlowPlayer" },
          ],
        },
      ],
      affinityCatalog,
      craftStore: engine.store,
    });
    assert.ok(buildAudit !== null);

    const md = formatInspectMarkdown(rep, buildAudit);
    assert.equal(md.includes("[T1 unknown]"), false);
    assert.equal(md.includes("[Affinity:greater explicit.stat_2541588780|1]"), true);
    assert.equal(md.includes("Build: 5 items -> tier 5/7"), true);
    assert.equal(md.includes("[CRITICAL CONFLICT]"), true);

    const auditMd = formatAuditMarkdown({
      resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
      findings: [],
      affinityAudit: buildAudit,
    });
    assert.equal(auditMd.includes("Pale Sovereign's Demand"), true);
    assert.equal(auditMd.includes("explicit.stat_2541588780|1"), true);
    assert.equal(auditMd.includes("[CRITICAL CONFLICT]"), true);
  });

  it("omits affinities field for regular items and omits Affinity section for regular audits", () => {
    const engine = loadCraftEngine({ assetsDir: ASSETS_DIR });
    const affinityCatalog = loadAffinityCatalogAsset({ assetsDir: ASSETS_DIR });
    const rareRaw = [
      "Rarity: RARE",
      "Gale Band",
      "Ruby Ring",
      "--------",
      "Item Level: 80",
      "--------",
      "+30% to Fire Resistance",
    ].join("\n");
    const rep = inspectItemText(rareRaw, engine, { affinityCatalog });
    const serialized = serializeInspectionReport(rep);
    assert.equal("affinities" in serialized, false);

    const auditMd = formatAuditMarkdown({
      resistances: { policy: "cap_plus_overcap_buffer_no_equalization" },
      findings: [],
    });
    assert.equal(auditMd.includes("Pale Sovereign's Demand"), false);
  });
});
