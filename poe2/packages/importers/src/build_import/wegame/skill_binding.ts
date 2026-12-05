// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalBoolean, readOptionalNumber, readOptionalString } from "@pob4agents/core";
import { isRecord } from "../../shared/guards.js";
import { type GemCandidate, parseLeadingInt, type WeGameTranslator } from "./translate.js";

export interface RenderedGem {
  readonly cand: GemCandidate;
  readonly level: number;
  readonly quality: number;
  readonly corrupted: boolean;
}

export interface RenderedSkillGroup {
  readonly gems: readonly RenderedGem[];
  readonly source?: string | undefined;
  readonly slot?: string | undefined;
  readonly label?: string | undefined;
}

export interface EquippedGrantedSkillRef {
  readonly itemId: number;
  readonly itemName: string;
  readonly slotName: string;
  readonly skillId: string;
  readonly name: string;
  readonly level: number | null;
}

export interface TreeGrantedSkillRef {
  readonly nodeId: number;
  readonly skillName: string;
  readonly level: number;
}

function parseGemProperty(
  gemObj: Readonly<Record<string, unknown>>,
  propType: number,
): number | null {
  if (!Array.isArray(gemObj.properties)) {
    return null;
  }
  for (const prop of gemObj.properties) {
    if (
      isRecord(prop) &&
      readOptionalNumber(prop, "type") === propType &&
      Array.isArray(prop.values)
    ) {
      const first = prop.values[0];
      if (Array.isArray(first) && first[0] !== undefined) {
        return parseLeadingInt(String(first[0]));
      }
    }
  }
  return null;
}

function extractSupportGems(
  skill: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
): RenderedGem[] {
  const supports: RenderedGem[] = [];
  if (!Array.isArray(skill.socketedItems)) {
    return supports;
  }
  for (const sup of skill.socketedItems) {
    if (!isRecord(sup)) {
      continue;
    }
    const supRes = translator.translateGem(
      readOptionalString(sup, "baseType") ?? "",
      readOptionalBoolean(sup, "support") ?? true,
    );
    if (supRes.warning !== null) {
      warnings.add(supRes.warning);
    }
    if (supRes.candidate === null) {
      continue;
    }
    supports.push({
      cand: supRes.candidate,
      level: parseGemProperty(sup, 5) ?? 1,
      quality: parseGemProperty(sup, 6) ?? 0,
      corrupted: readOptionalBoolean(sup, "corrupted") === true,
    });
  }
  return supports;
}

function matchItemGrantedSkill(
  cand: GemCandidate,
  rawLevel: number | null,
  itemSkills: readonly EquippedGrantedSkillRef[],
  usedIndices: Set<number>,
): EquippedGrantedSkillRef | null {
  const normName = cand.name.toLowerCase();
  let fallbackIdx = -1;
  for (let i = 0; i < itemSkills.length; i += 1) {
    if (usedIndices.has(i)) {
      continue;
    }
    const ref = itemSkills[i];
    if (ref === undefined) {
      continue;
    }
    const sameSkill = ref.skillId === cand.skillId || ref.name.toLowerCase() === normName;
    if (!sameSkill) {
      continue;
    }
    if (rawLevel !== null && ref.level === rawLevel) {
      usedIndices.add(i);
      return ref;
    }
    if (fallbackIdx < 0) {
      fallbackIdx = i;
    }
  }
  if (fallbackIdx >= 0) {
    usedIndices.add(fallbackIdx);
    return itemSkills[fallbackIdx] ?? null;
  }
  return null;
}

function matchTreeGrantedSkill(
  cand: GemCandidate,
  treeSkills: readonly TreeGrantedSkillRef[],
  usedIndices: Set<number>,
): TreeGrantedSkillRef | null {
  const normName = cand.name.toLowerCase();
  for (let i = 0; i < treeSkills.length; i += 1) {
    if (usedIndices.has(i)) {
      continue;
    }
    const ref = treeSkills[i];
    if (ref !== undefined && ref.skillName.toLowerCase() === normName) {
      usedIndices.add(i);
      return ref;
    }
  }
  return null;
}

/**
 * Bind WeGame `GetSkills` entries into native PoB2 `<Skill>` groups:
 * - Normal `SkillSlots` skills stay regular groups.
 * - Item-granted skills (`inventoryId !== "SkillSlots"` matching an equipped item's `grantedSkills`)
 *   bind `source="Item:<id>:<name>"` + `slot="<slot>"` (preventing false attribute requirements and
 *   duplicates); any linked support gems are preserved in a companion `<Skill slot="<slot>">` group
 *   so PoB2 `CalcSetup.lua` links them onto the granted skill without wiping `group.gemList`.
 * - Ascendancy/tree-granted skills matching an allocated tree node bind `source="Tree:<nodeId>"`
 *   when unsupported (preventing duplicate groups), while preserving linked supports when present.
 */
export function buildBoundWeGameSkillGroups(
  skills: readonly Record<string, unknown>[],
  translator: WeGameTranslator,
  warnings: Set<string>,
  equippedGrantedSkills: readonly EquippedGrantedSkillRef[],
  allocatedTreeGrantedSkills: readonly TreeGrantedSkillRef[],
): RenderedSkillGroup[] {
  const groups: RenderedSkillGroup[] = [];
  const usedItemIndices = new Set<number>();
  const usedTreeIndices = new Set<number>();

  for (const skill of skills) {
    const activeRes = translator.translateGem(
      readOptionalString(skill, "baseType") ?? "",
      readOptionalBoolean(skill, "support") === true,
    );
    if (activeRes.warning !== null) {
      warnings.add(activeRes.warning);
    }
    if (activeRes.candidate === null) {
      continue;
    }

    const cand = activeRes.candidate;
    const rawLevel = parseGemProperty(skill, 5);
    const quality = parseGemProperty(skill, 6) ?? 0;
    const corrupted = readOptionalBoolean(skill, "corrupted") === true;
    const inventoryId = (readOptionalString(skill, "inventoryId") ?? "").trim();
    const isRegularSlot = inventoryId === "SkillSlots";
    const supports = extractSupportGems(skill, translator, warnings);

    if (!isRegularSlot) {
      const itemMatch =
        inventoryId !== "AscendancySkills"
          ? matchItemGrantedSkill(cand, rawLevel, equippedGrantedSkills, usedItemIndices)
          : null;
      if (itemMatch !== null) {
        const effLevel = itemMatch.level ?? rawLevel ?? 1;
        groups.push({
          source: `Item:${itemMatch.itemId}:${itemMatch.itemName}`,
          slot: itemMatch.slotName,
          gems: [{ cand, level: effLevel, quality, corrupted }],
        });
        if (supports.length > 0) {
          groups.push({
            slot: itemMatch.slotName,
            label: `${cand.name} (Supports)`,
            gems: supports,
          });
        }
        continue;
      }

      const treeMatch = matchTreeGrantedSkill(cand, allocatedTreeGrantedSkills, usedTreeIndices);
      if (treeMatch !== null && supports.length === 0) {
        groups.push({
          source: `Tree:${treeMatch.nodeId}`,
          gems: [{ cand, level: treeMatch.level, quality, corrupted }],
        });
        continue;
      }
    }

    let lvl = rawLevel;
    if (lvl === null) {
      lvl = 1;
      if (!cand.isSupport) {
        warnings.add(`Missing gem level; defaulted to 1: ${cand.name}`);
      }
    }
    groups.push({
      gems: [{ cand, level: lvl, quality, corrupted }, ...supports],
    });
  }

  return groups;
}
