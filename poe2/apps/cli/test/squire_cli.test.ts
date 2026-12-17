// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SQUIRE_EQUIPMENT_SLOTS, SQUIRE_HIDDEN_OFFHAND_STAT } from "@pob4agents/core";
import { formatAuditMarkdown } from "../src/cli/commands/builds/audit_format.js";
import { formatLoadMarkdown } from "../src/cli/commands/builds/build_io.js";
import {
  formatItemsMarkdown,
  formatSummaryMarkdown,
} from "../src/cli/commands/builds/inspect_format.js";
import {
  formatSquireItemsSectionMarkdown,
  formatSquireSkillsSectionMarkdown,
} from "../src/cli/commands/builds/squire_format.js";
import { captureCli } from "./support/cli.js";

const SAMPLE_SQUIRE = {
  present: true,
  simulationPhase: "phase1_import_only",
  sourceNodeAllocated: true,
  itemSetId: 2,
  itemSetTitle: "[Squire] Equipment",
  equipmentStatus: "equipped",
  equippedSlotCount: 2,
  missingSlots: ["Helmet", "Body Armour", "Gloves", "Boots"],
  slots: [
    { slot: "Weapon 1", itemId: 101, name: "Squire Sword" },
    {
      slot: "Weapon 2",
      itemId: 102,
      name: "Iron Bulwark",
      defensiveOffhandKind: "shield",
      raw: "Rarity: RARE\nIron Bulwark\nBraced Tower Shield",
    },
  ],
  skillGroups: [
    {
      groupIndex: 2,
      enabled: true,
      squireGem: { name: "Summon Squire", level: 20, quality: 0, isSupport: false, enabled: true },
      activeSkills: [
        { name: "Rapid Assault", level: 20, quality: 20, isSupport: false, enabled: true },
        { name: "Intimidate", level: 20, quality: 0, isSupport: false, enabled: true },
      ],
      supports: [{ name: "Rage III", level: 1, quality: 0, isSupport: true, enabled: true }],
    },
  ],
  defensiveOffhandRisk: {
    detected: true,
    slot: "Weapon 2",
    itemName: "Iron Bulwark",
    kind: "shield",
    hiddenStat: SQUIRE_HIDDEN_OFFHAND_STAT,
    reason: `Squire off-hand 'Iron Bulwark' (Shield) can trigger defensive AI loops (${SQUIRE_HIDDEN_OFFHAND_STAT}).`,
  },
} as const;

describe("cli/squire formatting and --squire slot validation", () => {
  it("produces zero Squire output on non-Squire builds (0-drift guard)", () => {
    const baseLoad = formatLoadMarkdown(
      { buildInfo: { className: "Ranger", ascendClassName: "Deadeye", level: 90 } },
      "main",
    );
    assert.equal(baseLoad.includes("Squire"), false);

    const baseSum = formatSummaryMarkdown({
      build: { className: "Ranger", ascendClassName: "Deadeye", level: 90 },
      primaryDps: 1000,
      totalEhp: 2000,
      life: 1500,
      spirit: 100,
    });
    assert.equal(baseSum.includes("Squire"), false);

    const baseItems = formatItemsMarkdown({
      slots: [{ name: "Weapon 1", selItemId: 1 }],
      items: [{ id: 1, name: "Bow" }],
    });
    assert.equal(baseItems.includes("Squire"), false);

    const baseAudit = formatAuditMarkdown({ findings: [] });
    assert.equal(baseAudit.includes("Squire"), false);
  });

  it("renders Squire summaries across load, summary, items, items --squire, skills, and audit", () => {
    const loadMd = formatLoadMarkdown(
      {
        buildInfo: { className: "Duelist", ascendClassName: "Knight", level: 94 },
        squire: SAMPLE_SQUIRE,
      },
      "main",
    );
    assert.match(loadMd, /Squire \(Summon Squire\): 2\/6 gear slots \(ItemSet #2\)/);
    assert.match(loadMd, /Rapid Assault, Intimidate \(\+1 support\)/);
    assert.match(loadMd, /Phase 1 import only/);

    const sumMd = formatSummaryMarkdown({
      build: { className: "Duelist", ascendClassName: "Knight", level: 94 },
      primaryDps: 5000,
      totalEhp: 15000,
      life: 3200,
      spirit: 100,
      squire: SAMPLE_SQUIRE,
    });
    assert.match(sumMd, /Squire \(Summon Squire\): 2\/6 gear slots/);

    const itemsMd = formatItemsMarkdown({
      slots: [{ name: "Weapon 1", selItemId: 1 }],
      items: [{ id: 1, name: "Player Sword" }],
      squire: SAMPLE_SQUIRE,
    });
    assert.match(itemsMd, /\[Weapon 1\] #1 Player Sword/);
    assert.match(itemsMd, /#### Knight Squire Equipment \(ItemSet #2 \[Squire\] Equipment, 2\/6\)/);
    assert.match(itemsMd, /\[Weapon 2\] #102 Iron Bulwark \[shield AI loop risk\]/);

    const dedicatedMd = formatSquireItemsSectionMarkdown(SAMPLE_SQUIRE, {
      dedicated: true,
      includeRaw: true,
    });
    assert.match(dedicatedMd, /^### Knight Squire Equipment/);
    assert.match(dedicatedMd, /```text\nRarity: RARE\nIron Bulwark/);
    assert.match(dedicatedMd, /Empty Squire slots: Helmet, Body Armour, Gloves, Boots/);

    const nonSquireDedicated = formatSquireItemsSectionMarkdown(undefined, { dedicated: true });
    assert.match(nonSquireDedicated, /No Knight Summon Squire/);

    const skillsMd = formatSquireSkillsSectionMarkdown(SAMPLE_SQUIRE);
    assert.match(skillsMd, /#### Knight Squire Skill Group\(s\)/);
    assert.match(
      skillsMd,
      /Summon Squire \(L20\) \(Meta, enabled=true\) -> Active: Rapid Assault \(L20\/Q20\), Intimidate \(L20\) \| Supports: Rage III \(L1\)/,
    );

    const auditMd = formatAuditMarkdown({
      findings: [],
      squire: {
        present: true,
        simulationPhase: "phase1_import_only",
        equipmentStatus: "unavailable_from_source",
        equipmentSourceHint: "CN WeGame API does not export Knight Squire's 6-slot equipment.",
        equippedSlotCount: 0,
        missingSlots: [...SQUIRE_EQUIPMENT_SLOTS],
        slots: [],
        skillGroups: [],
      },
    });
    assert.match(auditMd, /#### Knight Squire \(Phase 1 Import Summary\)/);
    assert.match(auditMd, /CN WeGame API does not export Knight Squire/);
  });

  it("rejects non-Squire --slot arguments with POE2-INVALID-SLOT on `pob2 items --squire`", async () => {
    const res = await captureCli(["items", "--squire", "--slot", "Ring 1", "--json"]);
    assert.equal(res.code, 1);
    const parsed: unknown = JSON.parse(res.stdout);
    assert.equal(typeof parsed === "object" && parsed !== null, true);
    assert.match(res.stdout, /POE2-INVALID-SLOT/);
    assert.match(res.stdout, /not a Knight Squire equipment slot/);
  });
});
