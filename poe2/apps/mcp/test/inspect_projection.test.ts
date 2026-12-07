// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isRecord } from "@pob4agents/core";
import { DEFAULT_MCP_MAX_RESPONSE_BYTES } from "../src/config.js";
import { formatToolSuccess } from "../src/security.js";
import { projectInspectForMcp } from "../src/tools/inspect_projection.js";

function parseFormattedPayload(
  payload: Record<string, unknown>,
  limit: number,
): Record<string, unknown> {
  const formatted = formatToolSuccess(payload, limit);
  const first = formatted.content[0];
  assert.ok(first !== undefined && first.type === "text");
  const parsed: unknown = JSON.parse(first.text);
  assert.ok(isRecord(parsed));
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
          description: "Long skill description ".repeat(20),
          skillTypes: ["Spell", "Projectile", "Lightning"],
          inherentQualityStats: [
            {
              stat: "base_number_of_projectiles",
              label: "+0.2 projectiles per 1% quality",
              valuePerQuality: 0.2,
              totalAtGemQuality: 4,
              isAltQuality: false,
              source: "skill_inherent_quality",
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

    // Under an ultra-tight 2.5 KB budget, main skill detail and skillSets still survive without fallback truncation.
    const tight = projectInspectForMcp("skills", bloatedSkills, 2_500);
    const tightWire = parseFormattedPayload(tight, 2_500);
    assert.equal(tightWire.truncated, undefined);
    assert.equal(tightWire.mainSocketGroup, 2);
    assert.ok(Array.isArray(tightWire.skillSets) && tightWire.skillSets.length === 2);
    assert.ok(
      Array.isArray(tightWire.activeSkillDetails) && tightWire.activeSkillDetails.length === 1,
    );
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
});
