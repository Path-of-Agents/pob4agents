// SPDX-License-Identifier: GPL-3.0-only
import { readOptionalNumber, readStringOr } from "@pob4agents/core";
import type {
  EnemyEleResistsContext,
  ExtremeBaselineSnapshot,
  ExtremeInGameCheck,
} from "@pob4agents/schema";
import type {
  NegativeEnemyEleResists,
  Poe2BuildProfile,
  StatSnapshot,
  TreeGraph,
} from "@pob4agents/solvers";
import type { EquippedItemsResult } from "../inspect.js";
import type { SkillGroupsResult } from "../inspect_tree_skills.js";
import { readFiniteNumber, readRecordArray, roundTo } from "../worker_adapter.js";
import type { MainSkillCalibrationResult } from "./p1_skill_calibrate.js";
import {
  type EngineSkillIntervalMetadata,
  isSupportGemRecord,
  resolveEquippedSlotItems,
} from "./p1_skill_probe.js";

const XML_INPUT_TAG_RE = /<Input\b[^>]*>/gi;
const ENEMY_ELE_RES_ELEMENT_RE = /\bname="enemy(Fire|Cold|Lightning)Resist"/i;
const NEG_NUMBER_ATTR_RE = /\bnumber="(-\d+(?:\.\d+)?)"/i;
const CRIT_RECENTLY_NAME_RE = /\bname="conditionCritRecently"/i;
const BOOLEAN_TRUE_ATTR_RE = /\bboolean="true"/i;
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

  for (const match of shadowXml.matchAll(XML_INPUT_TAG_RE)) {
    const tag = match[0];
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
 * Detect whether the current build drives any elemental enemy resistance below 0%
 * (either via `deep_audit_probe`'s `enemyEleResists` or explicit negative enemy-res config).
 */
export function hasNegativeEnemyEleResist(
  enemyEleResists: EnemyEleResistsContext | null,
  shadowXml: string,
): boolean {
  const res = detectNegativeEnemyEleResists(enemyEleResists, shadowXml);
  return res.fire || res.cold || res.lightning;
}

/**
 * Return true if `<Config>` explicitly sets `conditionCritRecently` to `boolean="true"`.
 */
export function hasActiveConditionCritRecentlyInput(shadowXml: string): boolean {
  for (const match of shadowXml.matchAll(XML_INPUT_TAG_RE)) {
    const tag = match[0];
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

const RESTRICTED_CDR_SCOPE_RE =
  /\b(?:warcry|warcries|travel|guard|blink|charm|flask|mark|curse|minion|totem|brand|dodge|parry|banner|offering)\b/i;
const CDR_INC_RE = /(\d+(?:\.\d+)?)%\s+increased\s+cooldown\s+recovery\s+rate/i;
const CDR_RED_RE = /(\d+(?:\.\d+)?)%\s+reduced\s+cooldown\s+recovery\s+rate/i;

function sumCdrPctFromModLines(
  lines: readonly string[],
  opts: { readonly isSpell: boolean; readonly isTriggered: boolean },
): number {
  let total = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0 || RESTRICTED_CDR_SCOPE_RE.test(line)) {
      continue;
    }
    const low = line.toLowerCase();
    if (low.includes("spells have") && !opts.isSpell) {
      continue;
    }
    if (low.includes("triggered") && !opts.isTriggered) {
      continue;
    }
    if (low.includes("while ") || low.includes("if you ")) {
      continue;
    }
    const inc = CDR_INC_RE.exec(line);
    if (inc?.[1] !== undefined) {
      const val = Number.parseFloat(inc[1]);
      if (Number.isFinite(val)) {
        total += val;
      }
      continue;
    }
    const red = CDR_RED_RE.exec(line);
    if (red?.[1] !== undefined) {
      const val = Number.parseFloat(red[1]);
      if (Number.isFinite(val)) {
        total -= val;
      }
    }
  }
  return total;
}

/**
 * Extract real computed `durationSec` and `cdrPct` for `triggerModel` from live PoB2 `get_stats`
 * outputs (`Duration`, `SkillDuration`, `DurationMod`, `CooldownRecoveryRate`, `CooldownRecoveryPct`,
 * `CooldownRecoveryMod`, `CooldownRecovery`, `Cooldown` / `BaseCooldown`), falling back to
 * active equipped item + allocated tree CDR lines only when PoB2 omits cooldown output stats.
 */
export function extractComputedTriggerStats(params: {
  readonly statsMap: Readonly<Record<string, unknown>>;
  readonly intervalMeta: EngineSkillIntervalMetadata;
  readonly items: EquippedItemsResult;
  readonly treeGraph: TreeGraph | null;
  readonly allocatedNodes: readonly number[];
  readonly isSpell: boolean;
  readonly isTriggered: boolean;
}): {
  readonly durationSec?: number | undefined;
  readonly cdrPct?: number | undefined;
} {
  const { statsMap, intervalMeta } = params;

  // 1. Real computed Duration (seconds), preferring engine output over static base duration.
  const directDuration =
    readOptionalNumber(statsMap, "Duration") ?? readOptionalNumber(statsMap, "SkillDuration");
  const durationMod = readOptionalNumber(statsMap, "DurationMod");
  let durationSec: number | undefined;
  if (directDuration !== undefined && directDuration > 0) {
    durationSec = roundTo(directDuration, 3);
  } else if (
    durationMod !== undefined &&
    durationMod > 0 &&
    intervalMeta.durationSec !== undefined &&
    intervalMeta.durationSec > 0
  ) {
    durationSec = roundTo(intervalMeta.durationSec * durationMod, 3);
  } else if (intervalMeta.durationSec !== undefined && intervalMeta.durationSec > 0) {
    durationSec = roundTo(intervalMeta.durationSec, 3);
  }

  // 2. Real computed Cooldown Recovery Rate (%) from engine stats, then active gear + tree.
  let cdrPct: number | undefined;
  const directRate =
    readOptionalNumber(statsMap, "CooldownRecoveryRate") ??
    readOptionalNumber(statsMap, "CooldownRecoveryPct");
  const directMod = readOptionalNumber(statsMap, "CooldownRecoveryMod");
  const directRec = readOptionalNumber(statsMap, "CooldownRecovery");
  const effectiveCooldown = readOptionalNumber(statsMap, "Cooldown");
  const baseCooldown = readOptionalNumber(statsMap, "BaseCooldown") ?? intervalMeta.cooldownSec;

  if (directRate !== undefined) {
    cdrPct = roundTo(Math.max(0, directRate), 2);
  } else if (directMod !== undefined && directMod > 0) {
    cdrPct = roundTo(Math.max(0, (directMod - 1) * 100), 2);
  } else if (directRec !== undefined) {
    const normalized = directRec >= 1 && directRec <= 4 ? (directRec - 1) * 100 : directRec;
    cdrPct = roundTo(Math.max(0, normalized), 2);
  } else if (
    effectiveCooldown !== undefined &&
    effectiveCooldown > 0 &&
    baseCooldown !== undefined &&
    baseCooldown > 0
  ) {
    cdrPct = roundTo(Math.max(0, (baseCooldown / effectiveCooldown - 1) * 100), 2);
  } else {
    let summedCdr = 0;
    for (const eq of resolveEquippedSlotItems(params.items)) {
      const slotLow = eq.slot.toLowerCase();
      if (
        slotLow.includes("swap") ||
        slotLow.includes("set 3") ||
        slotLow.includes("flask") ||
        slotLow.includes("charm")
      ) {
        continue;
      }
      summedCdr += sumCdrPctFromModLines(eq.raw.split(/\r?\n/), {
        isSpell: params.isSpell,
        isTriggered: params.isTriggered,
      });
    }
    if (params.treeGraph !== null) {
      for (const nid of params.allocatedNodes) {
        const nd = params.treeGraph.nodes.get(nid);
        if (nd !== undefined) {
          summedCdr += sumCdrPctFromModLines(nd.stats, {
            isSpell: params.isSpell,
            isTriggered: params.isTriggered,
          });
        }
      }
    }
    if (summedCdr > 0) {
      cdrPct = roundTo(summedCdr, 2);
    }
  }

  return {
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(cdrPct !== undefined ? { cdrPct } : {}),
  };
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
  /\b(?:staff|quarterstaff|warstaff|two\s+hand|two-hand|maul|greatmace|greataxe|greatsword|warhammer|greatbow|bow|crossbow|spear)\b/i;
const ONE_HAND_WEAPON_RE =
  /\b(?:wand|sceptre|one\s+hand|one-hand|dagger|claw|flail|rapier|focus|shield|buckler)\b/i;

export function detectWeaponHandedness(items: EquippedItemsResult): "1h" | "2h" | undefined {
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
  return {
    dps: roundTo(params.primaryDps, 2),
    ehp: roundTo(params.statSnapshot.totalEhp, 2),
    life: roundTo(readFiniteNumber(params.statsMap, "Life", 0), 2),
    energyShield: roundTo(readFiniteNumber(params.statsMap, "EnergyShield", 0), 2),
    mana: roundTo(readFiniteNumber(params.statsMap, "Mana", 0), 2),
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
