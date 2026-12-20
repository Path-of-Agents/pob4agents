// SPDX-License-Identifier: GPL-3.0-only
/**
 * Summon Squire Phase 1.5 pure static audit checks (ZERO fake DPS estimation):
 *   1. Unarmed / weapon-class vs attack-skill mismatch conflict.
 *   2. Non-Attack active gem warning (Spell / Minion / Curse / Aura / Herald / Meta).
 *   3. `Holyflame Link` unsimulated reminder across Squire & player skill groups.
 *   4. Attribute & level equip-requirement risk warning on Squire gear.
 */
import { isRecord, readBooleanOr, readOptionalString } from "@pob4agents/core";
import type {
  SquireEquipmentSlotEntry,
  SquireEquipmentStatus,
  SquireSkillGroupSummary,
  SquireStaticAuditWarning,
} from "@pob4agents/schema";
import { parseItemAttrProfile } from "./what_if/equip_order.js";
import { readInteger, readRecordArray } from "./worker_adapter.js";

type WeaponClass =
  | "bow"
  | "crossbow"
  | "quarterstaff"
  | "mace"
  | "axe"
  | "sword"
  | "spear"
  | "claw"
  | "dagger"
  | "flail"
  | "wand"
  | "staff"
  | "sceptre"
  | "shield"
  | "quiver"
  | "focus"
  | "unknown";

const MARTIAL_WEAPON_CLASSES: ReadonlySet<WeaponClass> = new Set([
  "bow",
  "crossbow",
  "quarterstaff",
  "mace",
  "axe",
  "sword",
  "spear",
  "claw",
  "dagger",
  "flail",
]);

const BOW_ONLY_SKILLS: ReadonlySet<string> = new Set([
  "lightning arrow",
  "barrage",
  "rain of arrows",
  "snipe",
  "poisonburst arrow",
  "gas arrow",
  "stormcaller arrow",
  "electrocuting arrow",
  "freezing salvo",
  "spiral volley",
  "tornado shot",
  "magnetic salvo",
  "vine arrow",
  "escape shot",
]);

const CROSSBOW_ONLY_SKILLS: ReadonlySet<string> = new Set([
  "galvanic shards",
  "explosive shot",
  "high velocity rounds",
  "rapid shot",
  "plasma blast",
  "shockburst rounds",
  "glacial bolt",
  "fragmentation rounds",
  "armour piercing rounds",
  "permafrost bolts",
  "incendiary shot",
  "explosive grenade",
  "gas grenade",
  "flash grenade",
  "oil grenade",
  "voltaic grenade",
  "cluster grenade",
  "hailstorm rounds",
  "siege cascade",
]);

const QUARTERSTAFF_ONLY_SKILLS: ReadonlySet<string> = new Set([
  "tempest flurry",
  "ice strike",
  "storm wave",
  "falling thunder",
  "shattering palm",
  "flicker strike",
  "vaulting impact",
  "whirling assault",
  "tempest bell",
]);

const MACE_ONLY_SKILLS: ReadonlySet<string> = new Set([
  "sunder",
  "rolling slam",
  "boneshatter",
  "perfect strike",
  "hammer of the gods",
  "stampede",
  "molten blast",
  "supercharged slam",
  "volcanic fissure",
  "earthquake",
]);

const UNARMED_ONLY_SKILLS: ReadonlySet<string> = new Set([
  "hollow palm",
  "killing palm",
  "staggering palm",
]);

const KNOWN_NON_ATTACK_GEMS: ReadonlySet<string> = new Set([
  "spark",
  "arc",
  "fireball",
  "frostbolt",
  "comet",
  "eye of winter",
  "ball lightning",
  "flame wall",
  "orb of storms",
  "essence drain",
  "contagion",
  "despair",
  "flammability",
  "conductivity",
  "hypothermia",
  "enfeeble",
  "temporal chains",
  "vulnerability",
  "raise zombie",
  "raging spirits",
  "blasphemy",
  "archmage",
  "grim feast",
  "blink",
  "frost bomb",
  "solar orb",
  "ember fusillade",
  "detonate dead",
  "unearth",
  "bone cage",
  "bonestorm",
  "elemental weakness",
]);

const HOLYFLAME_LINK_RE = /(?:holyflame\s*link|圣焰连结|圣焰链接|連結\s*[：:]\s*聖焰)/i;
const HIGH_SINGLE_ATTR_THRESHOLD = 120;
const HIGH_MULTI_ATTR_THRESHOLD = 80;

function classifyWeaponClass(entry: SquireEquipmentSlotEntry, rawText?: string): WeaponClass {
  const combined =
    `${entry.itemType ?? ""} ${entry.baseName ?? ""} ${entry.name} ${rawText?.slice(0, 240) ?? ""}`.toLowerCase();
  if (combined.includes("crossbow")) return "crossbow";
  if (combined.includes("quarterstaff") || combined.includes("warstaff")) return "quarterstaff";
  if (combined.includes("quiver")) return "quiver";
  if (combined.includes("buckler") || combined.includes("shield")) return "shield";
  if (combined.includes("focus")) return "focus";
  if (combined.includes("sceptre")) return "sceptre";
  if (combined.includes("wand")) return "wand";
  if (combined.includes("staff")) return "staff";
  if (combined.includes("bow")) return "bow";
  if (combined.includes("mace") || combined.includes("maul") || combined.includes("hammer"))
    return "mace";
  if (combined.includes("axe")) return "axe";
  if (combined.includes("sword") || combined.includes("blade")) return "sword";
  if (combined.includes("spear") || combined.includes("lance")) return "spear";
  if (combined.includes("claw")) return "claw";
  if (combined.includes("dagger")) return "dagger";
  if (combined.includes("flail")) return "flail";
  return "unknown";
}

function isNonAttackGemName(nameLow: string): boolean {
  if (KNOWN_NON_ATTACK_GEMS.has(nameLow)) return true;
  if (
    nameLow.startsWith("cast on ") ||
    nameLow.startsWith("herald of ") ||
    nameLow.startsWith("skeletal ") ||
    nameLow.endsWith(" invocation")
  ) {
    return true;
  }
  return false;
}

export function detectHolyflameLinkInPayloads(
  skillsPayload: Readonly<Record<string, unknown>> | undefined,
  squireGroups: readonly SquireSkillGroupSummary[],
): boolean {
  for (const grp of squireGroups) {
    for (const g of [...grp.activeSkills, ...grp.supports]) {
      if (
        HOLYFLAME_LINK_RE.test(g.name) ||
        HOLYFLAME_LINK_RE.test(g.nameZh ?? "") ||
        HOLYFLAME_LINK_RE.test(g.skillId ?? "")
      ) {
        return true;
      }
    }
  }
  if (skillsPayload === undefined) return false;
  for (const grp of readRecordArray(skillsPayload, "groups")) {
    if (readBooleanOr(grp, "enabled", true) === false) continue;
    const rawGems = readRecordArray(grp, "gems");
    const gems = rawGems.length > 0 ? rawGems : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (readBooleanOr(gem, "enabled", true) === false) continue;
      const fields = [
        readOptionalString(gem, "nameSpec") ?? "",
        readOptionalString(gem, "name") ?? "",
        readOptionalString(gem, "nameZh") ?? "",
        readOptionalString(gem, "skillId") ?? "",
      ];
      if (fields.some((f) => HOLYFLAME_LINK_RE.test(f))) {
        return true;
      }
    }
  }
  return false;
}

export interface SquireStaticAuditInput {
  readonly equipmentStatus: SquireEquipmentStatus;
  readonly slots: readonly SquireEquipmentSlotEntry[];
  readonly skillGroups: readonly SquireSkillGroupSummary[];
  readonly rawByItemId: ReadonlyMap<number, string>;
  readonly itemById: ReadonlyMap<number, Readonly<Record<string, unknown>>>;
  readonly skillsPayload?: Readonly<Record<string, unknown>> | undefined;
  readonly buildInfo?: Readonly<Record<string, unknown>> | undefined;
}

export function evaluateSquireStaticChecks(input: SquireStaticAuditInput): {
  readonly holyflameLinkDetected: boolean;
  readonly staticWarnings: readonly SquireStaticAuditWarning[];
} {
  const warnings: SquireStaticAuditWarning[] = [];
  const enabledActives = input.skillGroups
    .filter((g) => g.enabled)
    .flatMap((g) => g.activeSkills.filter((s) => s.enabled));

  // 1. Collect equipped weapon classes when Squire gear is known.
  const weaponSlots = input.slots.filter((s) => s.slot === "Weapon 1" || s.slot === "Weapon 2");
  const weaponClasses = new Set<WeaponClass>();
  for (const ws of weaponSlots) {
    const raw = ws.raw ?? input.rawByItemId.get(ws.itemId);
    weaponClasses.add(classifyWeaponClass(ws, raw));
  }
  const hasMartialWeapon = [...weaponClasses].some((c) => MARTIAL_WEAPON_CLASSES.has(c));
  const hasCasterOnlyWeapon =
    !hasMartialWeapon &&
    (weaponClasses.has("wand") || weaponClasses.has("staff") || weaponClasses.has("sceptre"));
  const gearKnown =
    input.equipmentStatus === "equipped" || input.equipmentStatus === "empty_in_source";

  // 2. Non-Attack gem warning + weapon/unarmed vs attack skill mismatch.
  const nonAttackNames: string[] = [];
  const weaponMismatches: string[] = [];

  for (const gem of enabledActives) {
    const low = gem.name.trim().toLowerCase();
    if (isNonAttackGemName(low)) {
      nonAttackNames.push(gem.name);
      continue;
    }
    if (!gearKnown) continue;

    if (UNARMED_ONLY_SKILLS.has(low) && hasMartialWeapon) {
      weaponMismatches.push(`${gem.name}（空手技能，但侍从手持武器）`);
      continue;
    }
    if (BOW_ONLY_SKILLS.has(low) && !weaponClasses.has("bow")) {
      weaponMismatches.push(`${gem.name}（需弓类武器）`);
    } else if (CROSSBOW_ONLY_SKILLS.has(low) && !weaponClasses.has("crossbow")) {
      weaponMismatches.push(`${gem.name}（需弩类武器）`);
    } else if (QUARTERSTAFF_ONLY_SKILLS.has(low) && !weaponClasses.has("quarterstaff")) {
      weaponMismatches.push(`${gem.name}（需细杖类武器）`);
    } else if (MACE_ONLY_SKILLS.has(low) && !weaponClasses.has("mace")) {
      weaponMismatches.push(`${gem.name}（需锤类武器）`);
    } else if (
      !hasMartialWeapon &&
      !UNARMED_ONLY_SKILLS.has(low) &&
      !HOLYFLAME_LINK_RE.test(gem.name)
    ) {
      const stateLabel = hasCasterOnlyWeapon ? "仅装备法系武器" : "空手无武器";
      weaponMismatches.push(`${gem.name}（侍从${stateLabel}，无法稳定触发武器攻击）`);
    }
  }

  if (weaponMismatches.length > 0) {
    warnings.push({
      code: "weapon_skill_mismatch",
      severity: "warning",
      message: `骑士侍从武器与攻击技能冲突：${weaponMismatches.join("；")}（Phase 1.5 静态校验，不做假 DPS 估算）。`,
    });
  }
  if (nonAttackNames.length > 0) {
    warnings.push({
      code: "non_attack_gem",
      severity: "warning",
      message: `召唤侍从技能组中检出非攻击类主动宝石：${nonAttackNames.join("、")}（侍从以武器攻击技能为主，请核对是否误插法术/光环/召唤宝石）。`,
    });
  }

  // 3. Holyflame Link unsimulated reminder.
  const holyflameLinkDetected = detectHolyflameLinkInPayloads(
    input.skillsPayload,
    input.skillGroups,
  );
  if (holyflameLinkDetected) {
    warnings.push({
      code: "holyflame_link_unsimulated",
      severity: "advisory",
      message:
        "检测到 Holyflame Link（圣焰连结）与骑士侍从并存：PoB2 尚未模拟 Holyflame Link 对侍从的附加火焰伤害与连结增益（Phase 1.5 静态提醒，严禁凭空估算 DPS）。",
    });
  }

  // 4. Attribute / level equip requirement risk on Squire gear.
  const playerLevel = input.buildInfo !== undefined ? readInteger(input.buildInfo, "level", 0) : 0;
  const riskyItems: string[] = [];
  for (const sl of input.slots) {
    const itemRec = input.itemById.get(sl.itemId);
    const raw =
      sl.raw ??
      (itemRec !== undefined ? readOptionalString(itemRec, "raw") : undefined) ??
      input.rawByItemId.get(sl.itemId);
    let reqStr = itemRec !== undefined && isRecord(itemRec) ? readInteger(itemRec, "reqStr", 0) : 0;
    let reqDex = itemRec !== undefined && isRecord(itemRec) ? readInteger(itemRec, "reqDex", 0) : 0;
    let reqInt = itemRec !== undefined && isRecord(itemRec) ? readInteger(itemRec, "reqInt", 0) : 0;
    let reqLvl =
      itemRec !== undefined && isRecord(itemRec) ? readInteger(itemRec, "reqLevel", 0) : 0;
    if (raw !== undefined && raw.length > 0) {
      const prof = parseItemAttrProfile(raw);
      reqStr = Math.max(reqStr, prof.reqStr);
      reqDex = Math.max(reqDex, prof.reqDex);
      reqInt = Math.max(reqInt, prof.reqInt);
      reqLvl = Math.max(reqLvl, prof.reqLevel);
    }
    const reasons: string[] = [];
    if (playerLevel > 0 && reqLvl > playerLevel) {
      reasons.push(`需求等级 ${reqLvl} > 角色等级 ${playerLevel}`);
    }
    const highAttrs: string[] = [];
    if (reqStr >= HIGH_MULTI_ATTR_THRESHOLD) highAttrs.push(`Str ${reqStr}`);
    if (reqDex >= HIGH_MULTI_ATTR_THRESHOLD) highAttrs.push(`Dex ${reqDex}`);
    if (reqInt >= HIGH_MULTI_ATTR_THRESHOLD) highAttrs.push(`Int ${reqInt}`);
    if (Math.max(reqStr, reqDex, reqInt) >= HIGH_SINGLE_ATTR_THRESHOLD || highAttrs.length >= 2) {
      reasons.push(`高/多属性需求 (${highAttrs.join("/")})`);
    }
    if (reasons.length > 0) {
      riskyItems.push(`${sl.slot}「${sl.name}」: ${reasons.join("、")}`);
    }
  }
  if (riskyItems.length > 0) {
    warnings.push({
      code: "attr_requirement_risk",
      severity:
        playerLevel > 0 && riskyItems.some((r) => r.includes("需求等级")) ? "warning" : "advisory",
      message: `骑士侍从装备存在属性/等级穿戴风险：${riskyItems.join("；")}（请在游戏内核对侍从属性达标，避免装备失效）。`,
    });
  }

  return { holyflameLinkDetected, staticWarnings: warnings };
}
