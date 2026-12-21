// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { readBooleanOr, readOptionalNumber, readStringOr } from "@pob4agents/core";
import type { ExtremeEngineMissingGem } from "@pob4agents/schema";
import type { EquippedItemsResult } from "../inspect.js";
import type { SkillGroupsResult } from "../inspect_tree_skills.js";
import {
  type AnalyzerWorker,
  readFiniteNumber,
  readRecord,
  readRecordArray,
  roundTo,
} from "../worker_adapter.js";

export interface ResolvedEquippedSlotItem {
  readonly slot: string;
  readonly item: Readonly<Record<string, unknown>>;
  readonly raw: string;
  readonly baseName: string;
  readonly itemType: string;
}

/**
 * Join `itemsRes.slots` (`selItemId`/`selectedId`/`itemId`) with `itemsRes.items` (`id`),
 * falling back to direct `item.slot` entries used by lightweight mock tests.
 */
export function resolveEquippedSlotItems(
  itemsRes: EquippedItemsResult,
): readonly ResolvedEquippedSlotItem[] {
  const byId = new Map<number, Readonly<Record<string, unknown>>>();
  for (const it of itemsRes.items) {
    const id = readOptionalNumber(it, "id");
    if (id !== undefined && id > 0) {
      byId.set(Math.trunc(id), it);
    }
  }
  const out: ResolvedEquippedSlotItem[] = [];
  const seenSlots = new Set<string>();

  for (const sl of itemsRes.slots) {
    if (sl.inactive === true) {
      continue;
    }
    const slot = readStringOr(sl, "name").trim();
    if (slot.length === 0) {
      continue;
    }
    const selId =
      readOptionalNumber(sl, "selItemId") ??
      readOptionalNumber(sl, "selectedId") ??
      readOptionalNumber(sl, "itemId") ??
      0;
    if (selId <= 0) {
      continue;
    }
    const item = byId.get(Math.trunc(selId));
    if (item === undefined) {
      continue;
    }
    const slotLow = slot.toLowerCase();
    if (seenSlots.has(slotLow)) {
      continue;
    }
    seenSlots.add(slotLow);
    out.push({
      slot,
      item,
      raw: readStringOr(item, "raw"),
      baseName: readStringOr(item, "baseName").trim(),
      itemType: readStringOr(item, "type").trim() || slot,
    });
  }

  // Fallback for lightweight unit-test mocks that put `slot` directly on `items[]`.
  for (const item of itemsRes.items) {
    const slot = readStringOr(item, "slot").trim();
    if (slot.length === 0) {
      continue;
    }
    const slotLow = slot.toLowerCase();
    if (seenSlots.has(slotLow)) {
      continue;
    }
    seenSlots.add(slotLow);
    out.push({
      slot,
      item,
      raw: readStringOr(item, "raw"),
      baseName: readStringOr(item, "baseName").trim(),
      itemType: readStringOr(item, "type").trim() || slot,
    });
  }

  return out;
}

interface EngineSkillIndex {
  readonly skillIdsLower: ReadonlySet<string>;
  readonly skillNamesLower: ReadonlySet<string>;
  readonly gemIdsLower: ReadonlySet<string>;
}

const DEFAULT_ATTACK_NAMES_LOWER: ReadonlySet<string> = new Set([
  "mace strike",
  "dagger stab",
  "bow shot",
  "crossbow shot",
  "quarterstaff strike",
  "staff strike",
  "spear stab",
  "wand bolt",
  "unarmed strike",
  "claw slash",
  "sword slash",
  "axe chop",
  "flail strike",
  "default attack",
]);

function scanAllEngineSkillsIndex(engineDir: string | undefined): EngineSkillIndex | null {
  if (engineDir === undefined || engineDir.trim().length === 0) {
    return null;
  }
  const dataDir = path.join(engineDir, "PoE2", "Data");
  const skillsDir = path.join(dataDir, "Skills");
  if (!fs.existsSync(skillsDir)) {
    return null;
  }
  const skillIdsLower = new Set<string>();
  const skillNamesLower = new Set<string>();
  const gemIdsLower = new Set<string>();

  const skillKeyRe = /skills\["([^"]+)"\]\s*=/g;
  const skillNameRe = /^\s*(?:name|baseTypeName)\s*=\s*"([^"]+)"/gm;

  for (const entry of fs.readdirSync(skillsDir)) {
    if (!entry.endsWith(".lua")) {
      continue;
    }
    try {
      const content = fs.readFileSync(path.join(skillsDir, entry), "utf8");
      for (const m of content.matchAll(skillKeyRe)) {
        if (m[1] !== undefined) {
          skillIdsLower.add(m[1].trim().toLowerCase());
        }
      }
      for (const m of content.matchAll(skillNameRe)) {
        if (m[1] !== undefined) {
          skillNamesLower.add(m[1].trim().toLowerCase());
        }
      }
    } catch {
      // Best-effort read across engine skill Lua files
    }
  }

  const gemsLuaPath = path.join(dataDir, "Gems.lua");
  if (fs.existsSync(gemsLuaPath)) {
    try {
      const gemsText = fs.readFileSync(gemsLuaPath, "utf8");
      const gemKeyRe = /\["(Metadata\/Items\/[^"]+)"\]\s*=/g;
      for (const m of gemsText.matchAll(gemKeyRe)) {
        if (m[1] !== undefined) {
          gemIdsLower.add(m[1].trim().toLowerCase());
        }
      }
      for (const m of gemsText.matchAll(skillNameRe)) {
        if (m[1] !== undefined) {
          skillNamesLower.add(m[1].trim().toLowerCase());
        }
      }
    } catch {
      // Best-effort Gems.lua scan
    }
  }

  if (skillIdsLower.size === 0 && skillNamesLower.size === 0) {
    return null;
  }
  return { skillIdsLower, skillNamesLower, gemIdsLower };
}

function isBuiltinDefaultAttackGem(
  groupSource: string,
  name: string,
  skillId: string,
  gemId: string,
): boolean {
  if (groupSource.toLowerCase().includes("default attack")) {
    return true;
  }
  const gLow = gemId.toLowerCase();
  if (gLow.includes("skillgemplayerdefault") || gLow.includes("defaultattack")) {
    return true;
  }
  const sLow = skillId.toLowerCase();
  if (/^melee[a-z0-9]*player$/.test(sLow) || sLow.includes("defaultattack")) {
    return true;
  }
  return DEFAULT_ATTACK_NAMES_LOWER.has(name.toLowerCase());
}

/**
 * Detect gems genuinely absent from the local PoB2 engine across ALL `Data/Skills/*.lua`
 * (including `other.lua`, `minion.lua`, `spectre.lua`) and `Data/Gems.lua`, prioritizing
 * `skillId` / `gemId` lookup and exempting built-in weapon default attacks.
 */
export function detectEngineMissingGemsFull(
  skills: SkillGroupsResult,
  engineDir: string | undefined,
): readonly ExtremeEngineMissingGem[] {
  const index = scanAllEngineSkillsIndex(engineDir);
  if (index === null) {
    return [];
  }
  const missing: ExtremeEngineMissingGem[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < skills.groups.length; i += 1) {
    const grp = skills.groups[i];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const groupSource = readStringOr(grp, "source").trim();
    const gems =
      readRecordArray(grp, "gems").length > 0
        ? readRecordArray(grp, "gems")
        : readRecordArray(grp, "gemList");
    for (const gem of gems) {
      if (gem.enabled === false) {
        continue;
      }
      const name = (readStringOr(gem, "name") || readStringOr(gem, "nameSpec")).trim();
      const skillId = readStringOr(gem, "skillId").trim();
      const gemId = readStringOr(gem, "gemId").trim();
      if (name.length === 0) {
        continue;
      }
      const nameLow = name.toLowerCase();
      if (seen.has(nameLow)) {
        continue;
      }
      if (isBuiltinDefaultAttackGem(groupSource, name, skillId, gemId)) {
        continue;
      }
      const existsBySkillId = skillId.length > 0 && index.skillIdsLower.has(skillId.toLowerCase());
      const existsByGemId = gemId.length > 0 && index.gemIdsLower.has(gemId.toLowerCase());
      const existsByName = index.skillNamesLower.has(nameLow);
      if (existsBySkillId || existsByGemId || existsByName) {
        continue;
      }
      seen.add(nameLow);
      const isSupport =
        readBooleanOr(gem, "support", false) ||
        skillId.toLowerCase().startsWith("support") ||
        gemId.toLowerCase().includes("supportgem");
      missing.push({
        gemName: name,
        groupIndex: i + 1,
        role: isSupport ? "support" : "active",
        fallbackPlaceholder: isSupport ? "Added Lightning Damage" : "Arc",
        reason: `Gem '${name}' (skillId='${skillId || "none"}') not found in local engine Data/Skills/*.lua or Data/Gems.lua; candidate export will use a same-role placeholder.`,
      });
    }
  }
  return missing;
}

export interface EngineSkillIntervalMetadata {
  readonly durationSec?: number | undefined;
  readonly spawnIntervalSec?: number | undefined;
  readonly activeLimit?: number | undefined;
}

function extractSkillLuaBlock(content: string, skillId: string): string | null {
  const marker = `skills["${skillId}"]`;
  const start = content.indexOf(marker);
  if (start < 0) {
    return null;
  }
  const nextSkill = content.indexOf('\nskills["', start + marker.length);
  return nextSkill > start ? content.slice(start, nextSkill) : content.slice(start);
}

function readConstantStatFromBlock(block: string, statName: string): number | null {
  const escaped = statName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`\\{\\s*"${escaped}"\\s*,\\s*(-?\\d+(?:\\.\\d+)?)\\s*\\}`);
  const m = re.exec(block);
  if (m?.[1] === undefined) {
    return null;
  }
  const parsed = Number.parseFloat(m[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function readMatchingIntervalStatMs(block: string): number | null {
  const re =
    /\{\s*"([a-z0-9_]*(?:attack_interval_ms|repeat_interval_ms|trigger_interval_ms|interval_ms))"\s*,\s*(\d+(?:\.\d+)?)\s*\}/gi;
  let bestAttackMs: number | null = null;
  let bestAnyMs: number | null = null;
  for (const m of block.matchAll(re)) {
    const stat = (m[1] ?? "").toLowerCase();
    const rawVal = m[2];
    if (rawVal === undefined) continue;
    const val = Number.parseFloat(rawVal);
    if (!Number.isFinite(val) || val <= 0) continue;
    if (stat.includes("attack_interval_ms")) {
      bestAttackMs = bestAttackMs === null ? val : Math.min(bestAttackMs, val);
    } else if (bestAnyMs === null) {
      bestAnyMs = val;
    }
  }
  return bestAttackMs ?? bestAnyMs;
}

/**
 * Extract real duration, interval, and active-limit parameters from the local PoB2 engine's
 * `Data/Skills/*.lua` (e.g., `ByrnabasTornadoLightningPlayer`: `base_skill_effect_duration=6000`
 * -> 6s, `archon_of_chayula_tornado_attack_interval_ms=200` -> 0.2s) plus item `+N to Limit` mods.
 */
export function extractSkillIntervalMetadataFromEngine(params: {
  readonly engineDir: string | undefined;
  readonly skillId: string;
  readonly skillName: string;
  readonly equippedItems: readonly ResolvedEquippedSlotItem[];
}): EngineSkillIntervalMetadata {
  const { engineDir, skillId, skillName, equippedItems } = params;
  if (engineDir === undefined || engineDir.trim().length === 0) {
    return {};
  }
  const skillsDir = path.join(engineDir, "PoE2", "Data", "Skills");
  if (!fs.existsSync(skillsDir)) {
    return {};
  }

  let primaryBlock: string | null = null;
  const companionBlocks: string[] = [];
  const nameLineNeedle = `name = "${skillName.trim()}"`;

  for (const entry of fs.readdirSync(skillsDir)) {
    if (!entry.endsWith(".lua")) {
      continue;
    }
    const filePath = path.join(skillsDir, entry);
    let content = "";
    try {
      content = fs.readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    if (primaryBlock === null && skillId.length > 0 && content.includes(`skills["${skillId}"]`)) {
      primaryBlock = extractSkillLuaBlock(content, skillId);
    }
    if (skillName.trim().length > 0 && content.includes(nameLineNeedle)) {
      let cursor = 0;
      while (cursor < content.length) {
        const hit = content.indexOf(nameLineNeedle, cursor);
        if (hit < 0) break;
        const blockStart = content.lastIndexOf('\nskills["', hit);
        if (blockStart >= 0) {
          const nextBlock = content.indexOf('\nskills["', hit);
          const blk =
            nextBlock > blockStart
              ? content.slice(blockStart, nextBlock)
              : content.slice(blockStart);
          companionBlocks.push(blk);
        }
        cursor = hit + nameLineNeedle.length;
      }
    }
  }

  const allBlocks = primaryBlock !== null ? [primaryBlock, ...companionBlocks] : companionBlocks;
  if (allBlocks.length === 0) {
    return {};
  }

  let durationMs: number | null = null;
  let intervalMs: number | null = null;
  let baseLimit: number | null = null;

  for (const blk of allBlocks) {
    if (durationMs === null) {
      durationMs = readConstantStatFromBlock(blk, "base_skill_effect_duration");
    }
    if (intervalMs === null) {
      intervalMs = readMatchingIntervalStatMs(blk);
    }
    if (baseLimit === null) {
      baseLimit =
        readConstantStatFromBlock(blk, "skill_desired_amount_override") ??
        readConstantStatFromBlock(blk, "active_skill_base_limit") ??
        readConstantStatFromBlock(blk, "base_number_of_storms_allowed");
    }
  }

  // Add equipped item `+N to Limit` bonuses (e.g. Byrnabas: "Storm Skills have +1 to Limit").
  let bonusLimit = 0;
  const isStormSkill =
    allBlocks.some((b) => b.includes("SkillType.Storm")) ||
    skillName.toLowerCase().includes("storm");
  if (isStormSkill) {
    const stormLimitRe = /storm\s+skills\s+have\s+\+(\d+)\s+to\s+limit/i;
    for (const eq of equippedItems) {
      const m = stormLimitRe.exec(eq.raw);
      if (m?.[1] !== undefined) {
        bonusLimit += Number.parseInt(m[1], 10);
      }
    }
  }

  const durationSec =
    durationMs !== null && durationMs > 0 ? roundTo(durationMs / 1000, 3) : undefined;
  const spawnIntervalSec =
    intervalMs !== null && intervalMs > 0 ? roundTo(intervalMs / 1000, 3) : undefined;
  const activeLimit =
    baseLimit !== null && baseLimit > 0
      ? Math.max(1, Math.trunc(baseLimit) + bonusLimit)
      : bonusLimit > 0
        ? 1 + bonusLimit
        : undefined;

  return {
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(spawnIntervalSec !== undefined ? { spawnIntervalSec } : {}),
    ...(activeLimit !== undefined ? { activeLimit } : {}),
  };
}

export function resolvePrimarySkillMeta(
  skills: SkillGroupsResult,
  selectedMainSocketGroup: number,
): {
  readonly primarySkillName: string;
  readonly primarySkillId: string;
  readonly primarySkillSource: string;
  readonly primarySkillTypes: readonly string[] | undefined;
} {
  const mainGroupRec = skills.groups[Math.max(0, selectedMainSocketGroup - 1)];
  const mainDetail =
    skills.activeSkillDetails.find(
      (d) => d.groupIndex === selectedMainSocketGroup || d.isMainGroup,
    ) ?? skills.activeSkillDetails[0];
  const mainGroupGems =
    mainGroupRec !== undefined
      ? readRecordArray(mainGroupRec, "gems").length > 0
        ? readRecordArray(mainGroupRec, "gems")
        : readRecordArray(mainGroupRec, "gemList")
      : [];
  const mainActiveGem = mainGroupGems.find((g) => g.enabled !== false && g.support !== true);
  const primarySkillName =
    mainDetail?.name ||
    (mainActiveGem !== undefined
      ? (readStringOr(mainActiveGem, "name") || readStringOr(mainActiveGem, "nameSpec")).trim()
      : "") ||
    (mainGroupRec !== undefined ? readStringOr(mainGroupRec, "label") : "");
  const primarySkillId =
    mainActiveGem !== undefined ? readStringOr(mainActiveGem, "skillId").trim() : "";
  const primarySkillSource =
    mainGroupRec !== undefined ? readStringOr(mainGroupRec, "source").trim() : "";
  return {
    primarySkillName,
    primarySkillId,
    primarySkillSource,
    primarySkillTypes: mainDetail?.skillTypes,
  };
}

export interface MainSkillCalibrationResult {
  readonly originalGroup: number;
  readonly selectedGroup: number;
  readonly calibrated: boolean;
  readonly originalSkillName: string;
  readonly selectedSkillName: string;
  readonly originalDps: number;
  readonly selectedDps: number;
  readonly groupSpeedByName: ReadonlyMap<string, number>;
  readonly warning: string | null;
}

function readGroupPrimaryGemName(grp: Readonly<Record<string, unknown>>): string {
  const gems =
    readRecordArray(grp, "gems").length > 0
      ? readRecordArray(grp, "gems")
      : readRecordArray(grp, "gemList");
  const activeGem = gems.find((g) => g.enabled !== false && g.support !== true) ?? gems[0];
  if (activeGem !== undefined) {
    const nm = (readStringOr(activeGem, "name") || readStringOr(activeGem, "nameSpec")).trim();
    if (nm.length > 0) return nm;
  }
  return readStringOr(grp, "label").trim();
}

function isLowUtilityOrDefaultGroup(grp: Readonly<Record<string, unknown>>, name: string): boolean {
  const srcLow = readStringOr(grp, "source").trim().toLowerCase();
  if (srcLow.includes("default attack")) {
    return true;
  }
  const low = name.toLowerCase();
  return (
    low === "shroud" ||
    low === "raise shield" ||
    low === "blink" ||
    low === "dodge roll" ||
    low.includes("presence") ||
    low.includes("wind dancer") ||
    low.includes("herald of")
  );
}

/**
 * Probe enabled skill groups inside the isolated shadow CoW sandbox so a low-DPS utility group
 * (like R1's `Shroud` at 74 DPS) automatically calibrates to the build's real main output skill
 * (like `Thunderous Impact` at 265k DPS), while recording each skill group's measured Speed (APS)
 * for accurate trigger-rate modeling (e.g., `Leap Slam` APS).
 */
export async function calibrateMainSocketGroupInShadow(params: {
  readonly worker: AnalyzerWorker;
  readonly skills: SkillGroupsResult;
  readonly currentStatsMap: Readonly<Record<string, unknown>>;
  readonly explicitMainGroup?: number | undefined;
}): Promise<MainSkillCalibrationResult> {
  const { worker, skills, currentStatsMap, explicitMainGroup } = params;
  const originalGroup = Math.max(1, skills.mainSocketGroup);
  const origGrpRec = skills.groups[originalGroup - 1];
  const originalSkillName =
    origGrpRec !== undefined ? readGroupPrimaryGemName(origGrpRec) : "Primary Skill";
  const originalDps =
    readFiniteNumber(currentStatsMap, "CombinedDPS", 0) ||
    readFiniteNumber(currentStatsMap, "TotalDPS", 0);
  const groupSpeedByName = new Map<string, number>();

  if (
    explicitMainGroup !== undefined &&
    explicitMainGroup >= 1 &&
    explicitMainGroup <= skills.groups.length
  ) {
    if (explicitMainGroup !== originalGroup) {
      await worker
        .call("set_build_field", { field: "mainSocketGroup", value: explicitMainGroup })
        .catch(() => null);
    }
    const selRec = skills.groups[explicitMainGroup - 1];
    const selName = selRec !== undefined ? readGroupPrimaryGemName(selRec) : originalSkillName;
    return {
      originalGroup,
      selectedGroup: explicitMainGroup,
      calibrated: explicitMainGroup !== originalGroup,
      originalSkillName,
      selectedSkillName: selName,
      originalDps,
      selectedDps: originalDps,
      groupSpeedByName,
      warning: null,
    };
  }

  if (skills.groups.length <= 1) {
    return {
      originalGroup,
      selectedGroup: originalGroup,
      calibrated: false,
      originalSkillName,
      selectedSkillName: originalSkillName,
      originalDps,
      selectedDps: originalDps,
      groupSpeedByName,
      warning: null,
    };
  }

  let bestGroup = originalGroup;
  let bestDps = originalDps;
  let bestName = originalSkillName;
  let probeSupported = true;

  for (let i = 0; i < skills.groups.length; i += 1) {
    const grp = skills.groups[i];
    if (grp === undefined || grp.enabled === false) {
      continue;
    }
    const gi = i + 1;
    const grpName = readGroupPrimaryGemName(grp);
    if (grpName.length === 0) {
      continue;
    }
    const isDefault = readStringOr(grp, "source").trim().toLowerCase().includes("default attack");
    try {
      await worker.call("set_build_field", { field: "mainSocketGroup", value: gi }, 15_000);
      const stPayload = await worker.call("get_stats", {}, 15_000);
      const rawSt = readRecord(stPayload, "stats");
      const stMap = Object.keys(rawSt).length > 0 ? rawSt : stPayload;
      const dps =
        readFiniteNumber(stMap, "CombinedDPS", 0) || readFiniteNumber(stMap, "TotalDPS", 0);
      const spd = readFiniteNumber(stMap, "Speed", 0);
      if (spd > 0) {
        groupSpeedByName.set(grpName.toLowerCase(), spd);
      }
      if (!isDefault && dps > bestDps) {
        bestGroup = gi;
        bestDps = dps;
        bestName = grpName;
      }
    } catch {
      probeSupported = false;
      break;
    }
  }

  const origIsUtility =
    origGrpRec !== undefined && isLowUtilityOrDefaultGroup(origGrpRec, originalSkillName);
  const shouldCalibrate =
    probeSupported &&
    bestGroup !== originalGroup &&
    bestDps > 0 &&
    (originalDps <= 0 ||
      (origIsUtility && bestDps >= Math.max(originalDps * 2, originalDps + 500)) ||
      bestDps >= Math.max(originalDps * 10, originalDps + 5000));

  const selectedGroup = shouldCalibrate ? bestGroup : originalGroup;
  if (probeSupported) {
    await worker
      .call("set_build_field", { field: "mainSocketGroup", value: selectedGroup }, 15_000)
      .catch(() => null);
  }

  return {
    originalGroup,
    selectedGroup,
    calibrated: shouldCalibrate,
    originalSkillName,
    selectedSkillName: shouldCalibrate ? bestName : originalSkillName,
    originalDps,
    selectedDps: shouldCalibrate ? bestDps : originalDps,
    groupSpeedByName,
    warning: shouldCalibrate
      ? `Auto-calibrated target main skill from SkillGroup#${originalGroup} (${originalSkillName}, ${roundTo(originalDps, 2)} DPS) to SkillGroup#${selectedGroup} (${bestName}, ${roundTo(bestDps, 2)} DPS).`
      : null,
  };
}
