// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { z } from "zod";
import {
  DiagnoseOutputSchema,
  LoadOutputSchema,
  SCHEMA_REGISTRY,
  SQUIRE_EQUIPMENT_SLOT_NAMES,
  type SquireDefensiveOffhandRisk,
  type SquireEquipmentSlotEntry,
  type SquireSkillGemSummary,
  type SquireSkillGroupSummary,
  type SquireSummary,
  SquireSummarySchema,
  SummaryOutputSchema,
  toJsonSchema,
} from "../src/index.js";
import {
  SquireDefensiveOffhandRiskSchema,
  SquireEquipmentSlotEntrySchema,
  type SquireSkillGemSummarySchema,
  type SquireSkillGroupSummarySchema,
} from "../src/squire.js";

type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type SameKeys<A, B> =
  Mutual<keyof A, keyof B> extends true
    ? false extends {
        [K in keyof A & keyof B]-?: Same<NonNullable<A[K]>, NonNullable<B[K]>>;
      }[keyof A & keyof B]
      ? false
      : true
    : false;
type Same<A, B> =
  Mutual<A, B> extends true
    ? [A] extends [readonly (infer EA)[]]
      ? [B] extends [readonly (infer EB)[]]
        ? Same<NonNullable<EA>, NonNullable<EB>>
        : false
      : [A] extends [object]
        ? SameKeys<A, B>
        : true
    : false;

const _squireTypesMatch: readonly true[] = [
  true satisfies Same<SquireSummary, z.infer<typeof SquireSummarySchema>>,
  true satisfies Same<SquireEquipmentSlotEntry, z.infer<typeof SquireEquipmentSlotEntrySchema>>,
  true satisfies Same<SquireSkillGemSummary, z.infer<typeof SquireSkillGemSummarySchema>>,
  true satisfies Same<SquireSkillGroupSummary, z.infer<typeof SquireSkillGroupSummarySchema>>,
  true satisfies Same<SquireDefensiveOffhandRisk, z.infer<typeof SquireDefensiveOffhandRiskSchema>>,
];

const SAMPLE_SQUIRE: SquireSummary = {
  present: true,
  simulationPhase: "phase1_import_only",
  sourceNodeAllocated: true,
  itemSetId: 2,
  itemSetTitle: "[Squire] Equipment",
  equipmentStatus: "equipped",
  equippedSlotCount: 1,
  missingSlots: ["Weapon 2", "Helmet", "Body Armour", "Gloves", "Boots"],
  slots: [
    {
      slot: "Weapon 1",
      itemId: 101,
      name: "Runic Greatsword",
      baseName: "Greatsword",
      itemType: "Two Hand Sword",
      defensiveOffhandKind: "parry",
    },
  ],
  skillGroups: [
    {
      groupIndex: 2,
      enabled: true,
      squireGem: {
        name: "Summon Squire",
        skillId: "SquireCompanionPlayer",
        level: 20,
        quality: 0,
        isSupport: false,
        enabled: true,
      },
      activeSkills: [
        {
          name: "Rapid Assault",
          skillId: "RapidAssaultPlayer",
          level: 20,
          quality: 20,
          isSupport: false,
          enabled: true,
        },
      ],
      supports: [
        {
          name: "Rage III",
          skillId: "SupportRagePlayerThree",
          level: 1,
          quality: 0,
          isSupport: true,
          enabled: true,
        },
      ],
    },
  ],
  defensiveOffhandRisk: {
    detected: true,
    slot: "Weapon 1",
    itemName: "Runic Greatsword",
    kind: "parry",
    hiddenStat: "does_not_use_item_granted_skills_except_block_parry",
    reason:
      "Squire weapon 'Runic Greatsword' (Two-Handed Parry) can trigger defensive AI loops (does_not_use_item_granted_skills_except_block_parry).",
  },
};

describe("@pob4agents/schema — Squire strict DTOs & daemon output alignment", () => {
  it("keeps exact compile-time key parity and strict round-trip validation on SquireSummarySchema", () => {
    assert.equal(_squireTypesMatch.length, 5);
    const parsed = SquireSummarySchema.parse(SAMPLE_SQUIRE);
    assert.deepEqual(parsed, SAMPLE_SQUIRE);
    assert.equal(SQUIRE_EQUIPMENT_SLOT_NAMES.length, 6);

    // Reject unknown keys on top-level and nested strict schemas.
    assert.equal(SquireSummarySchema.safeParse({ ...SAMPLE_SQUIRE, rogue: true }).success, false);
    assert.equal(
      SquireEquipmentSlotEntrySchema.safeParse({
        slot: "Weapon 1",
        itemId: 1,
        name: "Sword",
        extra: 1,
      }).success,
      false,
    );
    assert.equal(
      SquireDefensiveOffhandRiskSchema.safeParse({
        ...SAMPLE_SQUIRE.defensiveOffhandRisk,
        slot: "Ring 1",
      }).success,
      false,
    );

    const js = toJsonSchema(SCHEMA_REGISTRY.SquireSummary);
    assert.equal(js.type, "object");
  });

  it("accepts optional squire on LoadOutputSchema, SummaryOutputSchema, and DiagnoseOutputSchema.audit", () => {
    const buildInfo = {
      level: 90,
      classId: 3,
      className: "Duelist",
      ascendClassName: "Knight",
      treeVersion: "1_0",
    };
    const loadParsed = LoadOutputSchema.parse({
      ok: true,
      game: "poe2",
      loaded: true,
      target: "main",
      sourceLabel: "d2core",
      buildInfo,
      squire: SAMPLE_SQUIRE,
    });
    assert.equal(loadParsed.squire?.equippedSlotCount, 1);

    const summaryParsed = SummaryOutputSchema.parse({
      ok: true,
      game: "poe2",
      build: buildInfo,
      primaryDpsKey: "CombinedDPS",
      primaryDps: 5000,
      totalEhp: 15000,
      life: 3000,
      spirit: 100,
      offence: {},
      defence: {},
      warnings: [],
      squire: SAMPLE_SQUIRE,
    });
    assert.equal(summaryParsed.squire?.defensiveOffhandRisk?.slot, "Weapon 1");

    const resElem = {
      final: 75,
      total: 90,
      cap: 75,
      overcapBuffer: 15,
      capped: true,
      status: "capped_with_buffer" as const,
    };
    const diagParsed = DiagnoseOutputSchema.parse({
      ok: true,
      game: "poe2",
      summary: summaryParsed,
      audit: {
        resistances: {
          policy: "cap_plus_overcap_buffer_no_equalization",
          overcapTargetPct: 15,
          elements: { Fire: resElem, Cold: resElem, Lightning: resElem, Chaos: resElem },
          allElementalCapped: true,
          issues: [],
        },
        dehydration: {},
        squire: SAMPLE_SQUIRE,
      },
      findings: [],
    });
    assert.equal(diagParsed.audit.squire?.simulationPhase, "phase1_import_only");
  });
});
