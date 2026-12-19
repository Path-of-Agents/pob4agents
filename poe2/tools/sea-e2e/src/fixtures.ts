// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { findWorkspaceRoot } from "./binary.js";
import { toLf } from "./normalize.js";

// Inputs live here as strings, not as files: byte counts the binary reports (`xmlBytes`,
// `sizeBytes`) must not depend on how a checkout converts line ends. All of them are synthetic.

export const POE2_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="92" className="Witch" ascendClassName="Infernalist" />
  <Notes>^7Synthetic sea-e2e build notes</Notes>
  <Tree activeSpec="1"><Spec treeVersion="0_5" nodes="100,101,102" /></Tree>
  <Skills activeSkillSet="1"><SkillSet id="1" /></Skills>
  <Items activeItemSet="1"><ItemSet id="1" /></Items>
  <Config />
</PathOfBuilding2>
`;

export const POE1_BUILD_XML = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="95" className="Witch" ascendClassName="Necromancer" />
</PathOfBuilding>
`;

export const POE2_RARE_HELMET = `Item Class: Helmets
Rarity: Rare
Blight Crown
Kamasan Tiara
--------
Energy Shield: 240
--------
Item Level: 82
--------
+82 to maximum Life
+38% to Fire Resistance
+34% to Cold Resistance
`;

/** A rare bow with two prefixes and two suffixes, so one slot of each side is open. */
export const POE2_RARE_BOW = `Item Class: Bow
Rarity: Rare
Rare Bow
Warmonger Bow
--------
Item Level: 82
--------
144% increased Physical Damage
Adds 26 to 44 Physical Damage
15% increased Attack Speed
+3% to Critical Hit Chance
`;

/** A PoE1 body armour: its base does not exist in PoE2 and its sockets are colour-linked. */
export const POE1_RARE_BODY_ARMOUR = `Item Class: Body Armours
Rarity: Rare
Doom Shell
Vaal Regalia
--------
Energy Shield: 420
--------
Requirements:
Level: 68
Int: 194
--------
Sockets: B-B-B-B-B-B
--------
Item Level: 86
--------
+92 to maximum Life
+41% to Fire Resistance
`;

export const POE2_MAGIC_TABLET = `Item Class: Tablet
Rarity: Magic
Effective Breach Tablet
--------
Item Level: 82
--------
Adds an Otherworldy Breach to a Map (implicit)
10 uses remaining (implicit)
--------
Monsters have 15% increased Effectiveness
`;

export const TREE_GRAPH_JSON = `${JSON.stringify({
  nodes: [
    { id: 1, name: "Start", kind: "start", groupId: 1, stats: [], neighbors: [2, 3] },
    {
      id: 2,
      name: "Path A",
      kind: "small",
      groupId: 2,
      stats: ["+10% increased Spell Damage"],
      neighbors: [1, 4],
      metricGain: 2.0,
    },
    {
      id: 3,
      name: "Dead Leaf",
      kind: "small",
      groupId: 3,
      stats: ["+5 to Strength"],
      neighbors: [1],
      metricGain: 0.2,
    },
    {
      id: 4,
      name: "Big Notable",
      kind: "notable",
      groupId: 2,
      stats: ["+35% increased Spell Damage"],
      neighbors: [2],
      metricGain: 8.5,
    },
  ],
  allocatedIds: [1, 2, 3],
  candidates: [
    { nodeId: 4, preferredSet: 1, metricGain: 8.5, metricName: "CombinedDPS" },
    { nodeId: 3, preferredSet: 2, metricGain: 1.5, metricName: "CombinedDPS" },
  ],
})}\n`;

/** Marks an oversized inline argument; the input guard must never echo it. */
export const OVERSIZED_SENTINEL = "SEA_E2E_INLINE_SENTINEL";
/** 4,200 characters after the sentinel: past the 4,096-character inline input guard. */
export const OVERSIZED_INLINE = `${OVERSIZED_SENTINEL}_${"A".repeat(4200)}`;

/** The Simplified Chinese name of the Ritual Tablet, as a player would type it. */
export const ZH_RITUAL_TABLET = "\u9a71\u7075\u4eea\u5f0f\u77f3\u677f";

/** A one-step crafting flowchart for `craft verify-playbook`. */
export const CRAFT_PLAYBOOK_JSON = `${JSON.stringify({
  base: "Amethyst Ring",
  ilvl: 79,
  baseCostEx: 2,
  goalTargets: ["T2 maximum Mana"],
  steps: [
    {
      id: "t1",
      lever: "Perfect Orb of Transmutation",
      targetMods: ["T2 maximum Mana"],
      onHit: "end",
      onMiss: "restart",
    },
  ],
})}\n`;

/** The `--build-file` of the zero-quota trade commands: one equipped rare, no gems. */
export const TRADE_BUILD_FILE_JSON = `${JSON.stringify({
  items: [
    {
      slot: "Helmet",
      name: "Blight Crown",
      baseName: "Kamasan Tiara",
      rarity: "RARE",
      raw: POE2_RARE_HELMET,
    },
  ],
  gems: [],
  gradients: { maximum_energy_shield: 12.5 },
})}\n`;

/** A `--build-summary` with a fire resistance gap and negative chaos resistance. */
export const BUILD_SUMMARY_JSON = `${JSON.stringify({
  ok: true,
  game: "poe2",
  build: { level: 88, classId: 1, className: "Witch", ascendClassName: "Infernalist" },
  FireResist: 61,
  ColdResist: 75,
  LightningResist: 75,
  FireOvercap: 0,
  ColdOvercap: 12,
  LightningOvercap: 3,
  ChaosResist: -18,
  Life: 1900,
  EnergyShield: 2600,
  Spirit: 100,
  SpiritUnreserved: 40,
})}\n`;

/**
 * A `cookbook draft` submission. The Chinese fields are required by the schema; they are
 * escaped so this file stays ASCII.
 */
export const COOKBOOK_DRAFT_JSON = `${JSON.stringify({
  category: "skill",
  entity_kind: "active_skill",
  entity_name_en: "Glacial Bolt",
  entity_name_zh: "\u51b0\u5ddd\u5f29\u7bad",
  triggers: { skills: ["Glacial Bolt"] },
  trigger_condition: "sea-e2e synthetic: only when a minion shatters the crystal within 500ms",
  game_patch: "1.0.0",
  severity: "gate",
  gate_question_zh:
    "\u8fd9\u662f\u9ed1\u76d2\u56de\u5f52\u7528\u7684\u5408\u6210\u95ee\u9898\u5417\uff1f",
  pob_behavior: "sea-e2e synthetic: PoB2 keeps the single crystal model.",
  actual_behavior: "sea-e2e synthetic: in game the scaling differs for several crystals.",
  summary_zh:
    "\u5408\u6210\u6d4b\u8bd5\u6761\u76ee\uff0c\u4ec5\u7528\u4e8e\u9ed1\u76d2\u56de\u5f52\u3002",
  summary_en: "Synthetic sea-e2e entry, used only by the black-box suite.",
  evidence_type: "ingame_test",
  repro_steps: "1. Record 30 hits with self detonation.\n2. Compare with 30 minion shatters.",
  contributor: "sea_e2e",
})}\n`;

/**
 * golden-parity's 45-relic workload (best board score 965), the one input shared with another
 * tool: the two suites then pin the same solver answer for the same pool.
 */
export const RELIC_POOL_45_JSON = toLf(
  fs.readFileSync(
    path.join(
      findWorkspaceRoot(),
      "tools",
      "golden-parity",
      "fixtures",
      "workloads",
      "relic_pool_45.json",
    ),
    "utf8",
  ),
);
