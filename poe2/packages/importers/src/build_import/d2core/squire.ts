// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, isUnknownArray, ownValue, readNumberOr } from "@pob4agents/core";
import {
  formatSquireItemSetTitle,
  isSquireSkillGemIdentity,
  SQUIRE_ASCENDANCY_NODE_ID,
} from "@pob4agents/game-data";
import type { SquireEquipmentSlotName } from "@pob4agents/schema";
import { pob2XmlAttr } from "../xml_text.js";
import type { D2CoreEngineTables } from "./engine_tables.js";
import { renderD2CoreItem } from "./items.js";
import type { D2CoreRenderedSkillGroup } from "./skills.js";

/**
 * Strict 6-slot mapping for Knight Squire equipment (`variant.squireGear`).
 * Player-only slots (rings, amulet, belt, flasks, charms, swap weapons) are excluded.
 */
const D2CORE_SQUIRE_SLOT_MAP: ReadonlyMap<string, SquireEquipmentSlotName> = new Map([
  ["Weapon", "Weapon 1"],
  ["Offhand", "Weapon 2"],
  ["Helm", "Helmet"],
  ["BodyArmour", "Body Armour"],
  ["Gloves", "Gloves"],
  ["Boots", "Boots"],
]);

const EMPTY_FROM_ITEM_SKILL_LEVELS: ReadonlyMap<string, number> = new Map();

export interface BuiltD2CoreSquireGear {
  readonly hasSquireGearField: boolean;
  readonly slotBindings: readonly (readonly [SquireEquipmentSlotName, number])[];
}

/**
 * Render Knight Squire 6-slot equipment from `variant.squireGear` (or root `plan.squireGear`)
 * into `allItems` without injecting Squire item-granted skills into the player's
 * `equippedGrantedSkills` table.
 */
export function buildD2CoreVariantSquireGear(
  rawSquireGear: unknown,
  tables: D2CoreEngineTables,
  allItems: Array<readonly [number, string]>,
  nextItemIdBox: { value: number },
  warnings: Set<string>,
): BuiltD2CoreSquireGear {
  if (!isRecord(rawSquireGear)) {
    return { hasSquireGearField: false, slotBindings: [] };
  }
  const schemaVer = readNumberOr(rawSquireGear, "schemaVersion", 0);
  const itemsMap = isRecord(rawSquireGear.items) ? rawSquireGear.items : null;
  const sets = isUnknownArray(rawSquireGear.sets) ? rawSquireGear.sets : [];
  const activeSetIdx = Math.max(0, Math.trunc(readNumberOr(rawSquireGear, "active", 0)));
  const activeSet = isRecord(sets[activeSetIdx])
    ? sets[activeSetIdx]
    : isRecord(sets[0])
      ? sets[0]
      : null;
  const slotsObj = activeSet !== null && isRecord(activeSet.slots) ? activeSet.slots : null;
  if (schemaVer < 1 || itemsMap === null || slotsObj === null) {
    return { hasSquireGearField: false, slotBindings: [] };
  }

  const slotBindings: Array<readonly [SquireEquipmentSlotName, number]> = [];
  for (const [rawSlot, rawItemId] of Object.entries(slotsObj)) {
    if (typeof rawItemId !== "string") {
      continue;
    }
    const slotName = D2CORE_SQUIRE_SLOT_MAP.get(rawSlot);
    if (slotName === undefined) {
      warnings.add(`Non-Squire d2core squireGear slot skipped: ${rawSlot}`);
      continue;
    }
    const rawItem = ownValue(itemsMap, rawItemId);
    if (!isRecord(rawItem)) {
      continue;
    }
    const rendered = renderD2CoreItem(rawItem, tables, warnings, EMPTY_FROM_ITEM_SKILL_LEVELS);
    if (rendered === null) {
      continue;
    }
    const itemId = nextItemIdBox.value;
    nextItemIdBox.value += 1;
    allItems.push([itemId, rendered.text]);
    slotBindings.push([slotName, itemId]);
  }
  return { hasSquireGearField: true, slotBindings };
}

function isSquireSkillGroup(group: D2CoreRenderedSkillGroup): boolean {
  return group.gems.some((g) => isSquireSkillGemIdentity(g.meta));
}

export function variantUsesSquire(
  passivesNodes: readonly number[],
  skillGroups: readonly D2CoreRenderedSkillGroup[],
): boolean {
  if (passivesNodes.includes(SQUIRE_ASCENDANCY_NODE_ID)) {
    return true;
  }
  return skillGroups.some(isSquireSkillGroup);
}

/**
 * When Esteemed Mentor (`52006`) is allocated and a `Summon Squire` group is present, insert a
 * disabled `source="Tree:52006"` anchor so PoB2 `CalcSetup.lua` does not auto-spawn a duplicate
 * bare `Summon Squire` group while preserving all nested active skills and supports verbatim.
 */
export function normalizeD2CoreSquireSkillGroups(
  skillGroups: readonly D2CoreRenderedSkillGroup[],
  passivesNodes: readonly number[],
): readonly D2CoreRenderedSkillGroup[] {
  if (!passivesNodes.includes(SQUIRE_ASCENDANCY_NODE_ID)) {
    return skillGroups;
  }
  const treeSource = `Tree:${SQUIRE_ASCENDANCY_NODE_ID}`;
  if (skillGroups.some((g) => g.source === treeSource)) {
    return skillGroups;
  }
  const squireGroup = skillGroups.find((g) => g.enabled && isSquireSkillGroup(g));
  const squireGem = squireGroup?.gems.find((g) => isSquireSkillGemIdentity(g.meta));
  if (squireGroup === undefined || squireGem === undefined) {
    return skillGroups;
  }
  const anchor: D2CoreRenderedSkillGroup = {
    enabled: false,
    set1: true,
    set2: true,
    set3: true,
    source: treeSource,
    gems: [{ meta: squireGem.meta, level: 1, quality: 0 }],
  };
  return [...skillGroups, anchor];
}

/**
 * Pick 1-based `<Build mainSocketGroup>` preferring a non-Squire enabled active skill group
 * so Knight builds whose first skill group is `Summon Squire` (0 player DPS) do not mis-select it.
 */
export function selectD2CoreMainSocketGroup(
  skillGroups: readonly D2CoreRenderedSkillGroup[],
): number {
  const nonSquireActive = skillGroups.findIndex((g) => {
    if (!g.enabled) {
      return false;
    }
    const primary = g.gems.find((gem) => !gem.meta.isSupport);
    return primary !== undefined && !isSquireSkillGemIdentity(primary.meta);
  });
  if (nonSquireActive >= 0) {
    return nonSquireActive + 1;
  }
  const firstActive = skillGroups.findIndex(
    (g) => g.enabled && g.gems.some((gem) => !gem.meta.isSupport),
  );
  return firstActive >= 0 ? firstActive + 1 : 1;
}

export function warnIfMissingD2CoreSquireGear(
  variantName: string,
  passivesNodes: readonly number[],
  skillGroups: readonly D2CoreRenderedSkillGroup[],
  squireGear: BuiltD2CoreSquireGear,
  warnings: Set<string>,
): void {
  if (!variantUsesSquire(passivesNodes, skillGroups)) {
    return;
  }
  if (!squireGear.hasSquireGearField) {
    warnings.add(
      `d2core variant '${variantName}' uses Knight Summon Squire (Esteemed Mentor), but no squireGear 6-slot equipment was provided in this variant.`,
    );
  }
}

export function applyD2CoreVariantSquire(params: {
  readonly variantName: string;
  readonly rawSquireGear: unknown;
  readonly passivesNodes: readonly number[];
  readonly skillGroups: readonly D2CoreRenderedSkillGroup[];
  readonly tables: D2CoreEngineTables;
  readonly allItems: Array<readonly [number, string]>;
  readonly nextItemIdBox: { value: number };
  readonly warnings: Set<string>;
}): {
  readonly skillGroups: readonly D2CoreRenderedSkillGroup[];
  readonly squireSlotBindings: readonly (readonly [SquireEquipmentSlotName, number])[];
} {
  const squireGear = buildD2CoreVariantSquireGear(
    params.rawSquireGear,
    params.tables,
    params.allItems,
    params.nextItemIdBox,
    params.warnings,
  );
  const skillGroups = normalizeD2CoreSquireSkillGroups(params.skillGroups, params.passivesNodes);
  warnIfMissingD2CoreSquireGear(
    params.variantName,
    params.passivesNodes,
    skillGroups,
    squireGear,
    params.warnings,
  );
  return { skillGroups, squireSlotBindings: squireGear.slotBindings };
}

export function formatD2CoreSquireItemSetsXml(
  variants: ReadonlyArray<{
    readonly name: string;
    readonly squireSlotBindings: readonly (readonly [SquireEquipmentSlotName, number])[];
  }>,
  startingSetId: number,
): readonly string[] {
  const out: string[] = [];
  let nextSetId = startingSetId;
  for (const v of variants) {
    if (v.squireSlotBindings.length === 0) {
      continue;
    }
    const title = formatSquireItemSetTitle(variants.length === 1 ? undefined : v.name);
    out.push(
      `\t\t<ItemSet id="${nextSetId}" useSecondWeaponSet="false" weaponSet="1" title=${pob2XmlAttr(title)}>`,
    );
    for (const [slotName, itemId] of v.squireSlotBindings) {
      out.push(`\t\t\t<Slot name=${pob2XmlAttr(slotName)} itemId="${itemId}"/>`);
    }
    out.push("\t\t</ItemSet>");
    nextSetId += 1;
  }
  return out;
}
