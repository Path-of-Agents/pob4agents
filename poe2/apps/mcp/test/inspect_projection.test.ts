// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { DEFAULT_MCP_MAX_RESPONSE_BYTES } from "../src/config.js";
import { formatToolSuccess, measureDualTrackResultBytes } from "../src/security.js";
import { projectInspectForMcp } from "../src/tools/inspect_projection.js";

function parseFormattedPayload(
  payload: Record<string, unknown>,
  singlePayloadLimit: number,
): Record<string, unknown> {
  // Dual-track formatToolSuccess reserves singleLimit = floor(maxResponseBytes / 2) per track.
  const dualTrackBudget = singlePayloadLimit * 2;
  const formatted = formatToolSuccess(payload, dualTrackBudget);
  assert.ok(measureDualTrackResultBytes(formatted) <= dualTrackBudget);
  assert.ok(isRecord(formatted.structuredContent));
  const first = formatted.content[0];
  assert.ok(first !== undefined && first.type === "text");
  const parsed: unknown = JSON.parse(first.text);
  assert.ok(isRecord(parsed));
  assert.deepEqual(formatted.structuredContent, parsed);
  return parsed;
}

describe("MCP inspect budget projection for skills and items views", () => {
  it("progressively trims >24 KB inspect(view='skills') payloads while preserving mainSocketGroup, activeSkillDetails, and skillSets", () => {
    // Disabled group precedes mainSocketGroup=2 with no explicit .index field to verify stable index tracking.
    const bloatedSkills: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      build_id: "bld_heavy_skills",
      view: "skills",
      mainSocketGroup: 2,
      activeSkillSetId: 1,
      skillSets: [
        { id: 1, title: "Clear Setup", active: true },
        { id: 2, title: "Boss Setup", active: false },
      ],
      skillWeaponSets: Array.from({ length: 20 }, (_, i) => ({
        groupIndex: i + 1,
        weaponSet1: true,
        weaponSet2: false,
        extra: "w".repeat(120),
      })),
      activeSkillDetails: [
        {
          groupIndex: 2,
          gemIndex: 1,
          isMainGroup: true,
          name: "Spark",
          level: 20,
          gemQuality: 20,
          effectiveQuality: 25,
          description: "Long skill description ".repeat(20),
          skillTypes: ["Spell", "Projectile", "Lightning"],
          inherentQualityStats: [
            {
              stat: "base_projectile_speed_+%",
              label: "+1.5 projectile speed +% per 1% Q",
              valuePerQuality: 1.5,
              totalAtGemQuality: 30,
              totalAtEffectiveQuality: 37.5,
              source: "skill_inherent_quality",
            },
          ],
          gemlingAltQualityStats: [
            {
              stat: "base_number_of_projectiles",
              label: "+1 number of projectiles (per 5% Q)",
              valuePerQuality: 0.2,
              totalAtGemQuality: 0,
              active: false,
              source: "ascendancy_gemling_alt_quality",
            },
          ],
          qualitySourceNote: "inherentQualityStats only.",
        },
      ],
      groups: [
        {
          label: "Disabled Backup",
          enabled: false,
          gems: Array.from({ length: 6 }, (_, g) => ({
            name: `Disabled Gem ${g + 1}`,
            level: 20,
            quality: 20,
            enabled: false,
            support: g > 0,
            verboseBlob: "d".repeat(220),
          })),
        },
        {
          label: "Main Spark",
          enabled: true,
          gems: [
            {
              name: "Spark",
              level: 20,
              quality: 20,
              enabled: true,
              support: false,
              verboseBlob: "m".repeat(160),
            },
            {
              name: "Arcane Tempo",
              level: 20,
              quality: 20,
              enabled: true,
              support: true,
              verboseBlob: "s".repeat(160),
            },
          ],
        },
        ...Array.from({ length: 26 }, (_, idx) => ({
          label: `Utility Group ${idx + 3}`,
          enabled: true,
          gems: Array.from({ length: 5 }, (_, g) => ({
            name: `Utility Gem ${idx + 3}-${g + 1}`,
            level: 20,
            quality: 20,
            enabled: true,
            support: g > 0,
            verboseBlob: "u".repeat(180),
          })),
        })),
      ],
    };

    const rawBytes = Buffer.byteLength(JSON.stringify(bloatedSkills), "utf8");
    assert.ok(rawBytes > DEFAULT_MCP_MAX_RESPONSE_BYTES, `Expected >24KB, got ${rawBytes}`);

    const projected = projectInspectForMcp("skills", bloatedSkills, DEFAULT_MCP_MAX_RESPONSE_BYTES);
    const wire = parseFormattedPayload(projected, DEFAULT_MCP_MAX_RESPONSE_BYTES);
    assert.equal(wire.truncated, undefined);
    assert.equal(wire.mainSocketGroup, 2);
    assert.equal(wire.activeSkillSetId, 1);
    assert.ok(Array.isArray(wire.skillSets) && wire.skillSets.length === 2);
    assert.ok(Array.isArray(wire.activeSkillDetails) && wire.activeSkillDetails.length === 1);
    assert.ok(
      Array.isArray(wire.groups) &&
        wire.groups.some((g) => isRecord(g) && g.label === "Main Spark"),
    );

    // When budget pruning drops the preceding disabled group (Step 2), retained groups preserve their original 1-based index.
    const midBudget = 12_000;
    const mid = projectInspectForMcp("skills", bloatedSkills, midBudget);
    const midWire = parseFormattedPayload(mid, midBudget);
    assert.equal(midWire.truncated, undefined);
    assert.equal(midWire.mainSocketGroup, 2);
    assert.ok(typeof midWire.groupsOmitted === "number" && midWire.groupsOmitted >= 1);
    const midMain = Array.isArray(midWire.groups)
      ? midWire.groups.find(
          (g): g is Record<string, unknown> => isRecord(g) && g.label === "Main Spark",
        )
      : undefined;
    assert.ok(midMain !== undefined);
    assert.equal(midMain.index, 2);

    // Under an ultra-tight 2.5 KB budget, main skill detail and skillSets still survive without fallback truncation.
    const tight = projectInspectForMcp("skills", bloatedSkills, 2_500);
    const tightWire = parseFormattedPayload(tight, 2_500);
    assert.equal(tightWire.truncated, undefined);
    assert.equal(tightWire.mainSocketGroup, 2);
    assert.ok(Array.isArray(tightWire.skillSets) && tightWire.skillSets.length === 2);
    assert.ok(
      Array.isArray(tightWire.activeSkillDetails) && tightWire.activeSkillDetails.length === 1,
    );
    const tightDetail = tightWire.activeSkillDetails[0];
    assert.ok(isRecord(tightDetail));
    assert.equal(tightDetail.effectiveQuality, 25);
    assert.ok(
      Array.isArray(tightDetail.inherentQualityStats) &&
        tightDetail.inherentQualityStats.length === 1,
    );
    const tightInherent = tightDetail.inherentQualityStats[0];
    assert.ok(isRecord(tightInherent));
    assert.equal(tightInherent.totalAtGemQuality, 30);
    assert.equal(tightInherent.totalAtEffectiveQuality, 37.5);
    assert.ok(
      Array.isArray(tightDetail.gemlingAltQualityStats) &&
        tightDetail.gemlingAltQualityStats.length === 1,
    );
    const tightAlt = tightDetail.gemlingAltQualityStats[0];
    assert.ok(isRecord(tightAlt));
    assert.equal(tightAlt.active, false);
    assert.equal(tightAlt.totalAtGemQuality, 0);
    assert.equal(tightAlt.source, "ascendancy_gemling_alt_quality");
    const tightMain = Array.isArray(tightWire.groups)
      ? tightWire.groups.find((g): g is Record<string, unknown> => isRecord(g) && g.index === 2)
      : undefined;
    assert.ok(tightMain !== undefined);
  });

  it("progressively trims >24 KB inspect(view='items') payloads while preserving itemSets, activeItemSetId, and core gear", () => {
    const coreSlotNames = [
      "Weapon 1",
      "Helmet",
      "Body Armour",
      "Gloves",
      "Boots",
      "Amulet",
      "Ring 1",
      "Ring 2",
      "Belt",
    ] as const;
    const bloatedItems: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      build_id: "bld_heavy_items",
      view: "items",
      activeItemSetId: 1,
      itemSets: [
        { id: 1, title: "Mapping Gear", active: true },
        { id: 2, title: "Boss Gear", active: false },
      ],
      slots: [
        ...coreSlotNames.map((name, idx) => ({ name, selItemId: idx + 1, shown: true })),
        ...Array.from({ length: 8 }, (_, idx) => ({
          name: `Jewel ${idx + 1}`,
          selItemId: 100 + idx,
          shown: true,
        })),
      ],
      items: [
        ...coreSlotNames.map((slotName, idx) => ({
          id: idx + 1,
          name: `Core ${slotName} Item`,
          baseName: `Base ${slotName}`,
          rarity: "RARE",
          raw: `Rarity: RARE\nCore ${slotName}\n${"+40 to Maximum Life\n".repeat(35)}`,
          explicitMods: Array.from(
            { length: 10 },
            (_, m) => `+${10 + m}% increased Elemental Damage with Attack Skills #${idx}-${m}`,
          ),
        })),
        ...Array.from({ length: 8 }, (_, idx) => ({
          id: 100 + idx,
          name: `Jewel #${idx + 1}`,
          baseName: "Sapphire",
          rarity: "RARE",
          raw: `Rarity: RARE\nJewel #${idx + 1}\n${"+10% increased Spell Damage\n".repeat(30)}`,
          explicitMods: Array.from({ length: 8 }, (_, m) => `+${5 + m}% Critical Hit Chance`),
        })),
        ...Array.from({ length: 20 }, (_, idx) => ({
          id: 500 + idx,
          name: `Unequipped Stash Item #${idx + 1}`,
          baseName: "Warmonger Bow",
          rarity: "RARE",
          raw: `Rarity: RARE\nStash #${idx + 1}\n${"Long unequipped mod line\n".repeat(25)}`,
        })),
      ],
    };

    const rawBytes = Buffer.byteLength(JSON.stringify(bloatedItems), "utf8");
    assert.ok(rawBytes > DEFAULT_MCP_MAX_RESPONSE_BYTES, `Expected >24KB, got ${rawBytes}`);

    const projected = projectInspectForMcp("items", bloatedItems, DEFAULT_MCP_MAX_RESPONSE_BYTES);
    const wire = parseFormattedPayload(projected, DEFAULT_MCP_MAX_RESPONSE_BYTES);
    assert.equal(wire.truncated, undefined);
    assert.equal(wire.activeItemSetId, 1);
    assert.ok(Array.isArray(wire.itemSets) && wire.itemSets.length === 2);
    assert.ok(Array.isArray(wire.items) && wire.items.length >= 9);

    // Even under a tight 3.5 KB budget, itemSets and activeItemSetId stay intact without truncating JSON.
    const tight = projectInspectForMcp("items", bloatedItems, 3_500);
    const tightWire = parseFormattedPayload(tight, 3_500);
    assert.equal(tightWire.truncated, undefined);
    assert.equal(tightWire.activeItemSetId, 1);
    assert.ok(Array.isArray(tightWire.itemSets) && tightWire.itemSets.length === 2);
  });

  it("trims non-core slot records before evicting core items and bounds escape-heavy single-slot raw preview by JSON UTF-8 bytes", () => {
    const coreSlotNames = [
      "Weapon 1",
      "Helmet",
      "Body Armour",
      "Gloves",
      "Boots",
      "Amulet",
      "Ring 1",
      "Ring 2",
      "Belt",
    ] as const;
    const slotHeavyPayload: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      build_id: "bld_slot_heavy",
      view: "items",
      activeItemSetId: 1,
      itemSets: [{ id: 1, title: "Main", active: true }],
      slots: [
        ...coreSlotNames.map((name, idx) => ({ name, selItemId: idx + 1, shown: true })),
        ...Array.from({ length: 30 }, (_, idx) => ({
          name: `Jewel ${idx + 1}`,
          selItemId: 0,
          shown: true,
          note: "extra_non_core_slot_metadata_padding_value",
        })),
      ],
      items: coreSlotNames.map((slotName, idx) => ({
        id: idx + 1,
        slot: slotName,
        name: `Core ${slotName}`,
        baseName: `Base ${slotName}`,
        rarity: "RARE",
      })),
    };

    const budget = 2_400;
    const projected = projectInspectForMcp("items", slotHeavyPayload, budget);
    const wire = parseFormattedPayload(projected, budget);
    assert.equal(wire.truncated, undefined);
    assert.ok(typeof wire.slotsOmitted === "number" && wire.slotsOmitted > 0);
    assert.ok(Array.isArray(wire.items) && wire.items.length === 9);

    // Escape-heavy raw text (\n, quotes, backslashes expand ~2x in JSON) must converge strictly within byte budget.
    const escapeHeavyRaw = Array.from({ length: 180 }, (_, i) => `Line "${i}"\\path\n`).join("");
    const singleSlotPayload: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      build_id: "bld_escape_raw",
      view: "items",
      slot: "Body Armour",
      raw: escapeHeavyRaw,
    };
    const rawLimit = 1_200;
    const projectedRaw = projectInspectForMcp("items", singleSlotPayload, rawLimit);
    const jsonBytes = Buffer.byteLength(JSON.stringify(projectedRaw), "utf8");
    assert.ok(jsonBytes <= rawLimit, `Expected <= ${rawLimit}B, got ${jsonBytes}B`);
    assert.equal(projectedRaw.rawTruncated, true);
    const rawWire = parseFormattedPayload(projectedRaw, rawLimit);
    assert.equal(rawWire.truncated, undefined);
    assert.equal(rawWire.rawTruncated, true);
  });

  it("strips bulky squire.slots[*].raw in multi-slot items view to fit MCP budget without fallback truncation", () => {
    const squireRawBlob = "Rarity: RARE\n".concat("Explicit Mod Line\n".repeat(160));
    const payload: Record<string, unknown> = {
      ok: true,
      game: "poe2",
      build_id: "bld_squire_raw",
      view: "items",
      activeItemSetId: 1,
      itemSets: [{ id: 1, title: "Default", active: true }],
      slots: [{ name: "Weapon 1", selItemId: 1, shown: true }],
      items: [{ id: 1, slot: "Weapon 1", name: "Player Sword", rarity: "RARE" }],
      squire: {
        present: true,
        simulationPhase: "phase1_import_only",
        equipmentStatus: "equipped",
        equippedSlotCount: 2,
        missingSlots: ["Helmet", "Body Armour", "Gloves", "Boots"],
        slots: [
          { slot: "Weapon 1", itemId: 101, name: "Squire Sword", raw: squireRawBlob },
          { slot: "Weapon 2", itemId: 102, name: "Squire Shield", raw: squireRawBlob },
        ],
        skillGroups: [],
      },
    };
    const budget = 1_600;
    const projected = projectInspectForMcp("items", payload, budget);
    const wire = parseFormattedPayload(projected, budget);
    assert.equal(wire.truncated, undefined);
    assert.equal(wire.squireRawOmitted, true);
    assert.ok(isRecord(wire.squire) && Array.isArray(wire.squire.slots));
    assert.equal(wire.squire.slots.length, 2);
    for (const sl of wire.squire.slots) {
      assert.ok(isRecord(sl));
      assert.equal(Object.hasOwn(sl, "raw"), false);
    }
  });
});
