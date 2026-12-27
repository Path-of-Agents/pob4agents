// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalNumber, readStringOr } from "@pob4agents/core";
import { scanXmlOpenTags } from "@pob4agents/game-data";
import type {
  EnemyEleResistsContext,
  ExtremeBaselineSnapshot,
  ExtremeInGameCheck,
} from "@pob4agents/schema";
import type { NegativeEnemyEleResists, Poe2BuildProfile, StatSnapshot } from "@pob4agents/solvers";
import type { EquippedItemsResult } from "../inspect.js";
import type { SkillGroupsResult } from "../inspect_tree_skills.js";
import { readFiniteNumber, readRecordArray, roundTo } from "../worker_adapter.js";
import type { MainSkillCalibrationResult } from "./p1_skill_calibrate.js";
import { isSupportGemRecord, resolveEquippedSlotItems } from "./p1_skill_probe.js";

const ENEMY_ELE_RES_ELEMENT_RE = /\bname\s*=\s*["']enemy(Fire|Cold|Lightning)Resist["']/i;
const NEG_NUMBER_ATTR_RE = /\bnumber\s*=\s*["'](-\d+(?:\.\d+)?)["']/i;
const CRIT_RECENTLY_NAME_RE = /\bname\s*=\s*["']conditionCritRecently["']/i;
const BOOLEAN_TRUE_ATTR_RE = /\bboolean\s*=\s*["']true["']/i;
const ITEM_SOURCE_ID_RE = /^item:(\d+)(?::|$)/i;

/**
 * Detect per-element negative enemy resistance flags (Fire / Cold / Lightning)
 * from `deep_audit_probe`'s `enemyEleResists` and explicit `<Input>` config overrides.
 */
export function detectNegativeEnemyEleResists(
  enemyEleResists: EnemyEleResistsContext | null,
  shadowXml: string,
): NegativeEnemyEleResists {
  let fire = false;
  let cold = false;
  let lightning = false;

  if (enemyEleResists !== null) {
    const checkEl = (el: "Fire" | "Cold" | "Lightning"): boolean => {
      const detail = enemyEleResists.elements[el];
      if (detail.ignoresResistance === true) {
        return false;
      }
      return detail.effectiveResist < 0 || detail.preInversionResist < 0;
    };
    fire = checkEl("Fire");
    cold = checkEl("Cold");
    lightning = checkEl("Lightning");
  }

  for (const inputTag of scanXmlOpenTags(shadowXml, "Input", { caseInsensitive: true })) {
    const tag = inputTag.header;
    const elMatch = ENEMY_ELE_RES_ELEMENT_RE.exec(tag);
    if (elMatch?.[1] === undefined) {
      continue;
    }
    const negCfg = NEG_NUMBER_ATTR_RE.exec(tag);
    if (negCfg?.[1] !== undefined) {
      const val = Number.parseFloat(negCfg[1]);
      if (Number.isFinite(val) && val < 0) {
        const elLow = elMatch[1].toLowerCase();
        if (elLow === "fire") fire = true;
        else if (elLow === "cold") cold = true;
        else if (elLow === "lightning") lightning = true;
      }
    }
  }

  return { fire, cold, lightning };
}

/**
 * Return true if `<Config>` explicitly sets `conditionCritRecently` to `boolean="true"`.
 */
export function hasActiveConditionCritRecentlyInput(shadowXml: string): boolean {
  for (const inputTag of scanXmlOpenTags(shadowXml, "Input", { caseInsensitive: true })) {
    const tag = inputTag.header;
    if (CRIT_RECENTLY_NAME_RE.test(tag) && BOOLEAN_TRUE_ATTR_RE.test(tag)) {
      return true;
    }
  }
  return false;
}

function groupHasEnabledControlledDestruction(grp: Readonly<Record<string, unknown>>): boolean {
  if (grp.enabled === false) {
    return false;
  }
  const gems =
    readRecordArray(grp, "gems").length > 0
      ? readRecordArray(grp, "gems")
      : readRecordArray(grp, "gemList");
  for (const gem of gems) {
    if (gem.enabled === false) {
      continue;
    }
    const nm = `${readStringOr(gem, "name")} ${readStringOr(gem, "nameSpec")}`.toLowerCase();
    if (nm.includes("controlled destruction")) {
      return true;
    }
  }
  return false;
}

/**
 * Return true if the selected active skill group already has an enabled Controlled Destruction gem.
 */
export function hasExistingControlledDestructionInGroup(
  skills: SkillGroupsResult,
  groupIndex: number,
): boolean {
  const grp = skills.groups[Math.max(0, groupIndex - 1)];
  return grp !== undefined && groupHasEnabledControlledDestruction(grp);
}

/**
 * Return true if any enabled skill group in the build already uses Controlled Destruction.
 */
export function hasAnyEnabledControlledDestruction(skills: SkillGroupsResult): boolean {
  return skills.groups.some((grp) => groupHasEnabledControlledDestruction(grp));
}

function normalizeSkillToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/**
 * Emit structured advisories for skill variant mismatches (e.g. `nameSpec` vs resolved `name` or
 * `variantId` divergence, out-of-range `skillPart`, or duplicate conflicting variants across
 * enabled groups) and orphan support-only groups without an active skill or valid equipped source.
 */
export function detectSkillSetupAdvisories(params: {
  readonly skills: SkillGroupsResult;
  readonly items: EquippedItemsResult;
}): {
  readonly checks: readonly ExtremeInGameCheck[];
  readonly warnings: readonly string[];
} {
  const checks: ExtremeInGameCheck[] = [];
  const warnings: string[] = [];
  const resolvedItems = resolveEquippedSlotItems(params.items);
  const equippedSlotSet = new Set(resolvedItems.map((e) => e.slot.trim().toLowerCase()));
  const equippedItemIds = new Set<number>();
  for (const eq of resolvedItems) {
    const id = readOptionalNumber(eq.item, "id");
    if (id !== undefined && id > 0) {
      equippedItemIds.add(Math.trunc(id));
    }
  }
  const activeSkillSlots = new Set<string>();
  for (const grp of params.skills.groups) {
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    if (readStringOr(grp, "source").trim().length > 0) {
      continue;
    }
    const slotLow = readStringOr(grp, "slot").trim().toLowerCase();
    if (slotLow.length === 0) {
      continue;
    }
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");
    const hasActive = gems.some((gem) => {
      if (gem.enabled === false) return false;
      const nm = (readStringOr(gem, "name").trim() || readStringOr(gem, "nameSpec").trim()).trim();
      return nm.length > 0 && !isSupportGemRecord(gem);
    });
    if (hasActive) {
      activeSkillSlots.add(slotLow);
    }
  }
  const activeVariantsByName = new Map<
    string,
    Array<{ readonly groupIndex: number; readonly variantKey: string; readonly display: string }>
  >();

  for (let i = 0; i < params.skills.groups.length; i += 1) {
    const grp = params.skills.groups[i];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupIndex = i + 1;
    const label = readStringOr(grp, "label").trim() || `SkillGroup#${groupIndex}`;
    const slot = readStringOr(grp, "slot").trim();
    const source = readStringOr(grp, "source").trim();
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");

    let activeCount = 0;
    const supportNames: string[] = [];
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const name = readStringOr(gem, "name").trim();
      const nameSpec = readStringOr(gem, "nameSpec").trim();
      const skillId = readStringOr(gem, "skillId").trim();
      const variantId = readStringOr(gem, "variantId").trim();
      const displayName = name || nameSpec;
      if (displayName.length === 0) {
        continue;
      }

      if (isSupportGemRecord(gem)) {
        supportNames.push(displayName);
        continue;
      }

      activeCount += 1;
      const normName = normalizeSkillToken(name);
      const normSpec = normalizeSkillToken(nameSpec);
      const normSkill = normalizeSkillToken(skillId);
      const normVariant = normalizeSkillToken(variantId);

      // 1a. Gem nameSpec vs resolved name mismatch (indicates mismatched variant/skillId import)
      if (normName.length > 0 && normSpec.length > 0 && normName !== normSpec) {
        const reason = `SkillGroup#${groupIndex} gem nameSpec='${nameSpec}' resolved to '${name}' (skillId='${skillId || "none"}', variantId='${variantId || "none"}').`;
        checks.push({
          id: `skill_variant_mismatch:g${groupIndex}:${normSpec}`,
          category: "skill_variant_mismatch",
          target: `SkillGroup#${groupIndex} (${label})`,
          reason,
          actionRequired:
            "Verify the intended PoE2 skill gem variant/skillId in PoB2 Skills tab so DPS and support eligibility match in-game behavior.",
        });
        warnings.push(`[skill-variant-mismatch] ${reason}`);
      } else if (
        normVariant.length > 0 &&
        normSkill.length > 0 &&
        !normSkill.includes(normVariant) &&
        !normVariant.includes(normSkill)
      ) {
        const reason = `SkillGroup#${groupIndex} active gem '${displayName}' has divergent variantId='${variantId}' vs skillId='${skillId}'.`;
        checks.push({
          id: `skill_variant_mismatch:g${groupIndex}:${normVariant}`,
          category: "skill_variant_mismatch",
          target: `SkillGroup#${groupIndex} (${displayName})`,
          reason,
          actionRequired:
            "Re-select the active gem variant in PoB2 Skills tab to clear stale variantId/skillId mismatch.",
        });
        warnings.push(`[skill-variant-mismatch] ${reason}`);
      }

      // Track variants across enabled groups for cross-group conflict detection.
      const baseKey = normalizeSkillToken(displayName);
      const skillPart = readOptionalNumber(gem, "skillPart") ?? 0;
      const variantKey = `${normSkill || normVariant || baseKey}#p${Math.trunc(skillPart)}`;
      const list = activeVariantsByName.get(baseKey) ?? [];
      list.push({ groupIndex, variantKey, display: displayName });
      activeVariantsByName.set(baseKey, list);
    }

    // 2. Orphan support group: enabled group with >=1 support and 0 active gems.
    // Valid companion bindings: (a) equipped slot with no explicit source and no non-source active
    // group already owning that slot, or (b) `source="Item:<id>:..."` whose item ID is currently
    // equipped. Unequipped Item:<id> sources and unbound/conflicting support-only groups are flagged.
    const slotLow = slot.toLowerCase();
    const hasEquippedSlot = slotLow.length > 0 && equippedSlotSet.has(slotLow);
    const itemSourceMatch = ITEM_SOURCE_ID_RE.exec(source);
    const hasEquippedItemSource =
      itemSourceMatch?.[1] !== undefined &&
      equippedItemIds.has(Number.parseInt(itemSourceMatch[1], 10));
    const hasValidCompanionBinding =
      hasEquippedItemSource ||
      (hasEquippedSlot && source.length === 0 && !activeSkillSlots.has(slotLow));
    if (activeCount === 0 && supportNames.length > 0 && !hasValidCompanionBinding) {
      const slotHint =
        source.length > 0
          ? ` (detached from source '${source}'${slot.length > 0 ? ` on '${slot}'` : ""})`
          : slot.length > 0
            ? hasEquippedSlot
              ? ` (detached from active skill on '${slot}')`
              : ` (references unequipped slot '${slot}')`
            : " (no active skill or item/tree source)";
      const reason = `SkillGroup#${groupIndex} ('${label}') contains ${supportNames.length} enabled support gem(s) [${supportNames.slice(0, 4).join(", ")}] with 0 active skills${slotHint}.`;
      checks.push({
        id: `orphan_support_group:g${groupIndex}`,
        category: "orphan_support_group",
        target: `SkillGroup#${groupIndex} (${label})`,
        reason,
        actionRequired:
          "Link these supports to an active skill group, bind the companion item/tree source, or disable the orphan support group.",
      });
      warnings.push(`[orphan-support-group] ${reason}`);
    }
  }

  // 1b. Cross-group active skill variant mismatch (same skill enabled in multiple groups with divergent skillId/part).
  for (const [baseKey, entries] of activeVariantsByName.entries()) {
    if (entries.length < 2) {
      continue;
    }
    const distinctKeys = new Set(entries.map((e) => e.variantKey));
    if (distinctKeys.size > 1) {
      const first = entries[0];
      const groupList = entries.map((e) => `#${e.groupIndex}(${e.variantKey})`).join(", ");
      const reason = `Active skill '${first?.display ?? baseKey}' appears across multiple enabled groups with divergent variants/parts: ${groupList}.`;
      checks.push({
        id: `skill_variant_mismatch:multi:${baseKey}`,
        category: "skill_variant_mismatch",
        target: first?.display ?? baseKey,
        reason,
        actionRequired:
          "Confirm which skill group/variant is the true main damage link and disable duplicate mismatched groups.",
      });
      warnings.push(`[skill-variant-mismatch] ${reason}`);
    }
  }

  return { checks, warnings };
}

const TWO_HAND_WEAPON_RE =
  /\b(?:staff|quarterstaff|warstaff|two\s+hand|two-hand|maul|greatmace|greataxe|greatsword|warhammer|greatbow|bow|crossbow)\b/i;
const ONE_HAND_WEAPON_RE =
  /\b(?:wand|sceptre|spear|one\s+hand|one-hand|dagger|claw|flail|rapier|focus|shield|buckler)\b/i;

export function detectWeaponHandedness(
  items: Pick<EquippedItemsResult, "slots" | "items">,
): "1h" | "2h" | undefined {
  let hasWeapon1 = false;
  let hasWeapon2 = false;
  let weapon1Text = "";
  for (const eq of resolveEquippedSlotItems(items)) {
    const slot = eq.slot.toLowerCase();
    if (slot === "weapon 1" || slot === "weapon1") {
      hasWeapon1 = true;
      weapon1Text = `${eq.baseName} ${eq.raw}`;
    } else if (slot === "weapon 2" || slot === "weapon2") {
      hasWeapon2 = true;
    }
  }
  if (!hasWeapon1) {
    return undefined;
  }
  if (TWO_HAND_WEAPON_RE.test(weapon1Text)) {
    return "2h";
  }
  if (hasWeapon2 || ONE_HAND_WEAPON_RE.test(weapon1Text)) {
    return "1h";
  }
  return undefined;
}

export function buildBuildProfileTags(profile: Poe2BuildProfile): readonly string[] {
  const tags: string[] = [];
  if (profile.isCi) tags.push("CI");
  if (profile.isEsPrimary) tags.push("ES");
  if (profile.isManaPrimary) tags.push("Mana");
  if (profile.hasEldritchBattery) tags.push("EldritchBattery");
  if (profile.hasMindOverMatter) tags.push("MindOverMatter");
  if (profile.isArmourPrimary) tags.push("Armour");
  if (profile.isEvasionPrimary) tags.push("Evasion");
  if (profile.isBlockBuild) tags.push("Block");
  if (profile.isSpell) tags.push("Spell");
  if (profile.isAttack) tags.push("Attack");
  if (profile.isMinion) tags.push("Minion");
  if (profile.isCrit) tags.push("Crit");
  if (profile.isDot) tags.push("DoT");
  tags.push(profile.primaryDamageType);
  return tags;
}

export function collectEnabledSkillNames(skills: SkillGroupsResult): string {
  const parts: string[] = [];
  for (const grp of skills.groups) {
    if (grp.enabled === false) {
      continue;
    }
    const label = readStringOr(grp, "label");
    if (label.length > 0) parts.push(label);
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) continue;
      parts.push(readStringOr(gem, "name"), readStringOr(gem, "nameSpec"));
    }
  }
  return parts.join(" ");
}

export function buildP1BaselineSnapshot(params: {
  readonly primaryDps: number;
  readonly statSnapshot: StatSnapshot;
  readonly statsMap: Readonly<Record<string, unknown>>;
  readonly hardFloorsMet: boolean;
  readonly className: string;
  readonly ascendClassName: string;
  readonly level: number;
  readonly calibration: MainSkillCalibrationResult;
  readonly maxWeaponSets: 2 | 3;
  readonly lockedBridgeNodeIds: readonly number[];
  readonly buildProfile: Poe2BuildProfile;
  readonly verisiumAnvilAlerts: readonly string[];
}): ExtremeBaselineSnapshot {
  const { calibration } = params;
  const lifeUnresRaw = readOptionalNumber(params.statsMap, "LifeUnreserved");
  const manaUnresRaw = readOptionalNumber(params.statsMap, "ManaUnreserved");
  const manaRegenRaw = readOptionalNumber(params.statsMap, "ManaRegenRecovery");
  const manaRecoupRaw = readOptionalNumber(params.statsMap, "ManaRecoup");
  const momPctRaw = readOptionalNumber(params.statsMap, "sharedMindOverMatter");
  return {
    dps: roundTo(params.primaryDps, 2),
    ehp: roundTo(params.statSnapshot.totalEhp, 2),
    life: roundTo(readFiniteNumber(params.statsMap, "Life", 0), 2),
    ...(lifeUnresRaw !== undefined ? { lifeUnreserved: roundTo(lifeUnresRaw, 2) } : {}),
    energyShield: roundTo(readFiniteNumber(params.statsMap, "EnergyShield", 0), 2),
    mana: roundTo(readFiniteNumber(params.statsMap, "Mana", 0), 2),
    ...(manaUnresRaw !== undefined ? { manaUnreserved: roundTo(manaUnresRaw, 2) } : {}),
    ...(manaRegenRaw !== undefined ? { manaRegenRecovery: roundTo(manaRegenRaw, 2) } : {}),
    ...(manaRecoupRaw !== undefined && manaRecoupRaw > 0
      ? { manaRecoup: roundTo(manaRecoupRaw, 2) }
      : {}),
    ...(momPctRaw !== undefined && momPctRaw > 0
      ? { mindOverMatterPct: roundTo(momPctRaw, 2) }
      : {}),
    spiritUnreserved: roundTo(params.statSnapshot.spiritUnreserved, 2),
    hardFloorsMet: params.hardFloorsMet,
    className: params.className,
    ascendClassName: params.ascendClassName,
    level: params.level,
    selectedMainSocketGroup: calibration.selectedGroup,
    ...(calibration.calibrated
      ? {
          originalMainSocketGroup: calibration.originalGroup,
          mainSocketGroupCalibrated: true,
          originalMainSkillName: calibration.originalSkillName,
          selectedMainSkillName: calibration.selectedSkillName,
        }
      : {}),
    maxWeaponSets: params.maxWeaponSets,
    lockedBridgeNodeIds: params.lockedBridgeNodeIds,
    buildProfileTags: buildBuildProfileTags(params.buildProfile),
    verisiumAnvilAlerts: params.verisiumAnvilAlerts,
  };
}
