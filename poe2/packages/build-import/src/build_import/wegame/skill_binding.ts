// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  ownValue,
  readNonBlankString,
  readOptionalBoolean,
  readOptionalNumber,
  readOptionalString,
} from "@pob4agents/core";
import { isSquireSkillGemIdentity } from "@pob4agents/game-data";
import {
  formatUnrecognizedSkillGroupNote,
  formatUnrecognizedSupportsNote,
  type RawSkillNoteEntry,
} from "./skill_notes.js";
import { dedupeWeGameSkillGroups } from "./skill_selection.js";
import { EQUIPMENT_SLOT_MAP } from "./tables.js";
import {
  cleanWeGameText,
  type GemCandidate,
  parseLeadingInt,
  type WeGameTranslator,
} from "./translate.js";

export interface RenderedGem {
  readonly cand: GemCandidate;
  readonly level: number;
  readonly quality: number;
  readonly corrupted: boolean;
}

export interface RenderedSkillGroup {
  readonly gems: readonly RenderedGem[];
  readonly enabled?: boolean | undefined;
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
  readonly grantName?: string | undefined;
  readonly level: number | null;
  readonly hasGemEntry?: boolean | undefined;
}

export interface TreeGrantedSkillRef {
  readonly nodeId: number;
  readonly skillName: string;
  readonly level: number;
}

const LEVEL_PROP_NAMES: ReadonlySet<string> = new Set(["level", "等级", "等級"]);
const QUALITY_PROP_NAMES: ReadonlySet<string> = new Set(["quality", "品质", "品質"]);

function matchesGemPropType(prop: Readonly<Record<string, unknown>>, propType: number): boolean {
  const rawType = readOptionalNumber(prop, "type");
  if (rawType !== undefined) {
    return rawType === propType;
  }
  const rawName = readOptionalString(prop, "name");
  if (rawName === undefined) {
    return false;
  }
  const cleanName = cleanWeGameText(rawName).trim().toLowerCase();
  if (propType === 5) {
    return LEVEL_PROP_NAMES.has(cleanName);
  }
  if (propType === 6) {
    return QUALITY_PROP_NAMES.has(cleanName);
  }
  return false;
}

function parseGemProperty(
  gemObj: Readonly<Record<string, unknown>>,
  propType: number,
): number | null {
  if (!Array.isArray(gemObj.properties)) {
    return null;
  }
  for (const prop of gemObj.properties) {
    if (isRecord(prop) && matchesGemPropType(prop, propType) && Array.isArray(prop.values)) {
      const first = prop.values[0];
      if (Array.isArray(first) && first[0] !== undefined) {
        return parseLeadingInt(String(first[0]));
      }
    }
  }
  return null;
}

function readGemBaseName(gemObj: Readonly<Record<string, unknown>>): string {
  return readNonBlankString(gemObj, "baseType") ?? readNonBlankString(gemObj, "typeLine") ?? "";
}

function extractRawSocketedEntries(skill: Readonly<Record<string, unknown>>): RawSkillNoteEntry[] {
  const entries: RawSkillNoteEntry[] = [];
  if (!Array.isArray(skill.socketedItems)) {
    return entries;
  }
  for (const sup of skill.socketedItems) {
    if (!isRecord(sup)) {
      continue;
    }
    entries.push({
      rawName: readGemBaseName(sup),
      level: parseGemProperty(sup, 5),
      quality: parseGemProperty(sup, 6),
    });
  }
  return entries;
}

interface ExtractedSupportGems {
  readonly supports: RenderedGem[];
  readonly rawSupports: RawSkillNoteEntry[];
  readonly unrecognizedSupports: RawSkillNoteEntry[];
}

function extractSupportGems(
  skill: Readonly<Record<string, unknown>>,
  translator: WeGameTranslator,
  warnings: Set<string>,
): ExtractedSupportGems {
  const supports: RenderedGem[] = [];
  const rawSupports: RawSkillNoteEntry[] = [];
  const unrecognizedSupports: RawSkillNoteEntry[] = [];
  if (!Array.isArray(skill.socketedItems)) {
    return { supports, rawSupports, unrecognizedSupports };
  }
  for (const sup of skill.socketedItems) {
    if (!isRecord(sup)) {
      continue;
    }
    const rawName = readGemBaseName(sup);
    const rawLevel = parseGemProperty(sup, 5);
    const rawQuality = parseGemProperty(sup, 6);
    const rawEntry: RawSkillNoteEntry = { rawName, level: rawLevel, quality: rawQuality };
    rawSupports.push(rawEntry);
    const rawSupport = readOptionalBoolean(sup, "support");
    let supRes = translator.translateGem(rawName, rawSupport ?? true);
    if (rawSupport === undefined && supRes.candidate === null && !supRes.ambiguous) {
      const activeFallback = translator.translateGem(rawName, false);
      if (activeFallback.candidate !== null || activeFallback.ambiguous) {
        supRes = activeFallback;
      }
    }
    if (supRes.warning !== null) {
      warnings.add(supRes.warning);
    }
    if (supRes.candidate === null) {
      unrecognizedSupports.push(rawEntry);
      continue;
    }
    supports.push({
      cand: supRes.candidate,
      level: rawLevel ?? 1,
      quality: rawQuality ?? 0,
      corrupted: readOptionalBoolean(sup, "corrupted") === true,
    });
  }
  return { supports, rawSupports, unrecognizedSupports };
}

function matchItemGrantedSkill(
  cand: GemCandidate,
  rawLevel: number | null,
  preferredSlot: string | null,
  itemSkills: readonly EquippedGrantedSkillRef[],
  usedIndices: Set<number>,
  requirePreferredSlot = false,
): EquippedGrantedSkillRef | null {
  if (requirePreferredSlot && preferredSlot === null) {
    return null;
  }
  const normName = cand.name.toLowerCase();
  const normBase = (cand.baseTypeName ?? "").toLowerCase();
  let bestIdx = -1;
  let bestScore = -1;

  for (let i = 0; i < itemSkills.length; i += 1) {
    if (usedIndices.has(i)) {
      continue;
    }
    const ref = itemSkills[i];
    if (ref === undefined) {
      continue;
    }
    if (requirePreferredSlot && ref.slotName !== preferredSlot) {
      continue;
    }
    const refNormName = ref.name.toLowerCase();
    const refNormGrant = (ref.grantName ?? "").toLowerCase();
    const sameSkill =
      ref.skillId === cand.skillId ||
      refNormName === normName ||
      (normBase.length > 0 && (refNormGrant === normBase || refNormName === normBase)) ||
      (refNormGrant.length > 0 && refNormGrant === normName);
    if (!sameSkill) {
      continue;
    }

    // Score prefers exact slot match (dual-wield / WS1 vs WS2 disambiguation), then exact skillId,
    // then exact level match; ties preserve deterministic equipment order.
    let score = 0;
    if (preferredSlot !== null && ref.slotName === preferredSlot) {
      score += 8;
    }
    if (ref.skillId === cand.skillId) {
      score += 4;
    }
    if (rawLevel !== null && ref.level === rawLevel) {
      score += 2;
    } else if (ref.level === null && (rawLevel === null || rawLevel === 1)) {
      score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx >= 0) {
    usedIndices.add(bestIdx);
    return itemSkills[bestIdx] ?? null;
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
 *   prefer `isItemGranted` gem candidates, bind `source="Item:<id>:<name>"` + `slot="<slot>"` with
 *   exact implicit level alignment (`itemMatch.level ?? 1`), and attach any linked supports directly
 *   inside the sourced group (`gemList[2..N]`, preserved natively by PoB2 `CalcSetup.lua`) without
 *   spawning a synthetic `(Supports)` clone group that double-counts socketed gems.
 * - Ascendancy/tree-granted skills matching an allocated tree node bind `source="Tree:<nodeId>"`.
 *   When supports are attached, a disabled `source="Tree:<nodeId>"` anchor suppresses PoB2's
 *   auto-spawned duplicate while an enabled group keeps the linked supports active.
 */
interface PreMatchedItemSkill {
  readonly cand: GemCandidate;
  readonly itemMatch: EquippedGrantedSkillRef;
}

/**
 * Two-phase item-granted skill matching so explicit equipment-slot entries claim their exact
 * slot before unslotted entries bind remaining unused equipped items, while callers still emit
 * groups in the original `skills` order.
 */
function preMatchItemGrantedSkills(
  skills: readonly Record<string, unknown>[],
  translator: WeGameTranslator,
  equippedGrantedSkills: readonly EquippedGrantedSkillRef[],
): Map<number, PreMatchedItemSkill> {
  const matched = new Map<number, PreMatchedItemSkill>();
  if (equippedGrantedSkills.length === 0) {
    return matched;
  }

  const eligible: Array<{
    readonly idx: number;
    readonly cand: GemCandidate;
    readonly rawLevel: number | null;
    readonly preferredSlot: string | null;
  }> = [];

  for (let i = 0; i < skills.length; i += 1) {
    const skill = skills[i];
    if (skill === undefined) continue;
    const inventoryId = (readOptionalString(skill, "inventoryId") ?? "").trim();
    if (inventoryId === "SkillSlots" || inventoryId === "AscendancySkills") {
      continue;
    }
    const rawName = readGemBaseName(skill);
    const isSupport = readOptionalBoolean(skill, "support") === true;
    const itemGemRes = translator.translateGem(rawName, isSupport, { preferItemGranted: true });
    if (itemGemRes.candidate === null) {
      continue;
    }
    eligible.push({
      idx: i,
      cand: itemGemRes.candidate,
      rawLevel: parseGemProperty(skill, 5),
      preferredSlot: ownValue(EQUIPMENT_SLOT_MAP, inventoryId) ?? null,
    });
  }

  const usedItemIndices = new Set<number>();
  for (const entry of eligible) {
    if (entry.preferredSlot === null) continue;
    const itemMatch = matchItemGrantedSkill(
      entry.cand,
      entry.rawLevel,
      entry.preferredSlot,
      equippedGrantedSkills,
      usedItemIndices,
      true,
    );
    if (itemMatch !== null) {
      matched.set(entry.idx, { cand: entry.cand, itemMatch });
    }
  }
  for (const entry of eligible) {
    if (matched.has(entry.idx)) continue;
    const itemMatch = matchItemGrantedSkill(
      entry.cand,
      entry.rawLevel,
      entry.preferredSlot,
      equippedGrantedSkills,
      usedItemIndices,
      false,
    );
    if (itemMatch !== null) {
      matched.set(entry.idx, { cand: entry.cand, itemMatch });
    }
  }
  return matched;
}

export function buildBoundWeGameSkillGroups(
  skills: readonly Record<string, unknown>[],
  translator: WeGameTranslator,
  warnings: Set<string>,
  equippedGrantedSkills: readonly EquippedGrantedSkillRef[],
  allocatedTreeGrantedSkills: readonly TreeGrantedSkillRef[],
  preservedSkillNotes?: string[],
): RenderedSkillGroup[] {
  const groups: RenderedSkillGroup[] = [];
  const preMatchedItems = preMatchItemGrantedSkills(skills, translator, equippedGrantedSkills);
  const usedTreeIndices = new Set<number>();

  const recordUnrecognizedSupports = (
    active: RawSkillNoteEntry,
    resolvedNameEn: string,
    extracted: ExtractedSupportGems,
  ): void => {
    if (preservedSkillNotes === undefined || extracted.unrecognizedSupports.length === 0) {
      return;
    }
    const note = formatUnrecognizedSupportsNote(
      active,
      resolvedNameEn,
      extracted.unrecognizedSupports,
      extracted.rawSupports,
    );
    if (note !== null) {
      preservedSkillNotes.push(note);
    }
  };

  for (let i = 0; i < skills.length; i += 1) {
    const skill = skills[i];
    if (skill === undefined) continue;
    const rawName = readGemBaseName(skill);
    const isSupport = readOptionalBoolean(skill, "support") === true;
    const inventoryId = (readOptionalString(skill, "inventoryId") ?? "").trim();
    const isRegularSlot = inventoryId === "SkillSlots";

    const rawLevel = parseGemProperty(skill, 5);
    const rawQuality = parseGemProperty(skill, 6);
    const quality = rawQuality ?? 0;
    const corrupted = readOptionalBoolean(skill, "corrupted") === true;

    const preMatch = preMatchedItems.get(i);
    if (preMatch !== undefined) {
      const extracted = extractSupportGems(skill, translator, warnings);
      recordUnrecognizedSupports(
        { rawName, level: rawLevel ?? preMatch.itemMatch.level, quality: rawQuality },
        preMatch.cand.name,
        extracted,
      );
      // Engine-only triggered skills absent from Data/Gems.lua (hasGemEntry === false) are not
      // emitted into env.grantedSkills by PoB2 ModParser.lua; binding `source="Item:..."` would
      // cause CalcSetup.lua to prune the group on load, and bare `slot="..."` triggers legacy
      // support migration onto other item skills in that slot. Emit a self-contained group with
      // the active skill + linked supports so SkillsTab.lua resolves `data.skills[skillId]`.
      if (preMatch.itemMatch.hasGemEntry === false || preMatch.cand.gemId.length === 0) {
        const effLevel = rawLevel ?? preMatch.itemMatch.level ?? 1;
        groups.push({
          label: `${preMatch.cand.name} (${preMatch.itemMatch.slotName})`,
          gems: [
            { cand: preMatch.cand, level: effLevel, quality, corrupted },
            ...extracted.supports,
          ],
        });
        continue;
      }
      // Match PoB2 ModParser.lua:2181-2188: level-less `Grants Skill: <Name>` parses as level 1.
      // Attach linked supports directly onto the sourced Item: group (`gemList[2..N]`), which PoB2
      // CalcSetup.lua preserves natively when refreshing `gemList[1]`, avoiding synthetic
      // `(Supports)` clone groups that double-count gems (e.g. Gem Enthusiast).
      const effLevel = preMatch.itemMatch.level ?? 1;
      groups.push({
        source: `Item:${preMatch.itemMatch.itemId}:${preMatch.itemMatch.itemName}`,
        slot: preMatch.itemMatch.slotName,
        gems: [{ cand: preMatch.cand, level: effLevel, quality, corrupted }, ...extracted.supports],
      });
      continue;
    }

    const activeRes = translator.translateGem(rawName, isSupport);
    if (activeRes.warning !== null) {
      warnings.add(activeRes.warning);
    }
    if (activeRes.candidate === null) {
      if (preservedSkillNotes !== undefined) {
        const note = formatUnrecognizedSkillGroupNote(
          { rawName, level: rawLevel, quality: rawQuality },
          extractRawSocketedEntries(skill),
        );
        if (note !== null) {
          preservedSkillNotes.push(note);
        }
      }
      continue;
    }

    const cand = activeRes.candidate;
    const extracted = extractSupportGems(skill, translator, warnings);
    recordUnrecognizedSupports(
      { rawName, level: rawLevel, quality: rawQuality },
      cand.name,
      extracted,
    );
    const supports = extracted.supports;

    if (!isRegularSlot || isSquireSkillGemIdentity(cand)) {
      const treeMatch = matchTreeGrantedSkill(cand, allocatedTreeGrantedSkills, usedTreeIndices);
      if (treeMatch !== null) {
        if (supports.length === 0) {
          groups.push({
            source: `Tree:${treeMatch.nodeId}`,
            gems: [{ cand, level: treeMatch.level, quality, corrupted }],
          });
        } else {
          // PoB2 CalcSetup.lua:253 sets noSupports=true and auto-spawns `Tree:<nodeId>`.
          // Anchor a disabled source group to prevent duplicates while keeping supports active.
          groups.push({
            enabled: false,
            source: `Tree:${treeMatch.nodeId}`,
            gems: [{ cand, level: treeMatch.level, quality, corrupted }],
          });
          groups.push({
            label: `${cand.name} (Tree Supports)`,
            gems: [{ cand, level: rawLevel ?? treeMatch.level, quality, corrupted }, ...supports],
          });
        }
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

  return dedupeWeGameSkillGroups(groups);
}
