// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  isLuaTable,
  luaNumber,
  luaStringArray,
  luaTrueTagKeys,
  parseLuaIndexedTable,
} from "../lua/lua_reader.js";
import { parseUniquesLua } from "../lua/parsers.js";
import { parseGeneratedUniquesLua } from "../lua/parsers_extended.js";
import type { Pob2UniqueItem } from "../schemas.js";

export interface GroundSkillFacts {
  readonly file: string;
  readonly fromTree: boolean;
  readonly lineage: boolean;
  readonly tags: readonly string[];
  readonly requiredTags: readonly string[];
  readonly excludedTags: readonly string[];
  readonly gemFamily: readonly string[];
  readonly level1Requirement?: number | undefined;
  readonly level20Requirement?: number | undefined;
  readonly level1Spirit?: number | undefined;
  readonly qualityStats: readonly string[];
}

function skillTypeNames(values: readonly string[]): readonly string[] {
  return values.map((tag) => tag.replace(/^SkillType\./, "")).sort();
}

/** Statically parse the pinned Lua tables; never execute engine code. */
export function readGroundSkillFacts(dataDir: string): ReadonlyMap<string, GroundSkillFacts> {
  const out = new Map<string, GroundSkillFacts>();
  const dir = path.join(dataDir, "Skills");
  for (const name of fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".lua"))
    .sort()) {
    const fullPath = path.join(dir, name);
    if (!fs.lstatSync(fullPath).isFile()) continue;
    const tables = parseLuaIndexedTable(fs.readFileSync(fullPath, "utf8"), "skills");
    for (const [id, value] of Object.entries(tables)) {
      if (!isLuaTable(value)) continue;
      const e = value.entries;
      const levels = isLuaTable(e.levels) ? e.levels : undefined;
      const lvl1 = levels?.entries["1"] ?? levels?.array[0];
      const lvl20 = levels?.entries["20"] ?? levels?.array[19];
      const firstLevel = isLuaTable(lvl1) ? lvl1.entries : undefined;
      const twentiethLevel = isLuaTable(lvl20) ? lvl20.entries : undefined;
      const qualityStats: string[] = [];
      if (isLuaTable(e.qualityStats)) {
        for (const row of e.qualityStats.array) {
          if (!isLuaTable(row)) continue;
          const stat = row.array[0];
          const perQuality = row.array[1];
          if (
            typeof stat === "string" &&
            !stat.startsWith("dummy_") &&
            typeof perQuality === "number"
          ) {
            qualityStats.push(`${stat}: ${perQuality}/quality`);
          }
        }
      }
      out.set(id, {
        file: `Skills/${name}`,
        fromTree: e.fromTree === true,
        lineage: e.isLineage === true,
        tags: skillTypeNames(luaTrueTagKeys(e.skillTypes)),
        requiredTags: skillTypeNames(luaStringArray(e.requireSkillTypes)),
        excludedTags: skillTypeNames(luaStringArray(e.excludeSkillTypes)),
        gemFamily: luaStringArray(e.gemFamily),
        level1Requirement: luaNumber(firstLevel?.levelRequirement),
        level20Requirement: luaNumber(twentiethLevel?.levelRequirement),
        level1Spirit:
          luaNumber(firstLevel?.spiritReservationFlat) ?? luaNumber(firstLevel?.spiritReservation),
        qualityStats,
      });
    }
  }
  return out;
}

export interface GroundUniqueFacts {
  readonly file: string;
  readonly item: Pob2UniqueItem;
  readonly generated: boolean;
}

export function readGroundUniqueFacts(dataDir: string): readonly GroundUniqueFacts[] {
  const dir = path.join(dataDir, "Uniques");
  const result: GroundUniqueFacts[] = [];
  for (const name of fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".lua"))
    .sort()) {
    const fullPath = path.join(dir, name);
    if (!fs.lstatSync(fullPath).isFile()) continue;
    const items = parseUniquesLua(fs.readFileSync(fullPath, "utf8"), name.replace(/\.lua$/, ""));
    for (const item of items) result.push({ file: `Uniques/${name}`, item, generated: false });
  }
  const file = path.join(dir, "Special", "Generated.lua");
  if (fs.existsSync(file) && fs.lstatSync(file).isFile()) {
    for (const item of parseGeneratedUniquesLua(fs.readFileSync(file, "utf8"))) {
      result.push({ file: "Uniques/Special/Generated.lua", item, generated: true });
    }
  }
  return result;
}

export function summarizeGroundSkill(facts: GroundSkillFacts): string {
  const parts: string[] = ["PoB engine data (not a simulation result)."];
  if (facts.fromTree) parts.push("Granted by passive tree.");
  if (facts.lineage) parts.push("Lineage support.");
  if (facts.tags.length) parts.push(`Skill tags: ${facts.tags.join(", ")}.`);
  if (facts.requiredTags.length)
    parts.push(`Required support tags: ${facts.requiredTags.join(", ")}.`);
  if (facts.excludedTags.length)
    parts.push(`Excluded support tags: ${facts.excludedTags.join(", ")}.`);
  if (facts.gemFamily.length) parts.push(`Gem family: ${facts.gemFamily.join(", ")}.`);
  if (facts.level1Requirement !== undefined)
    parts.push(`Level 1 requirement: ${facts.level1Requirement}.`);
  if (facts.level20Requirement !== undefined)
    parts.push(`Level 20 requirement: ${facts.level20Requirement}.`);
  if (facts.level1Spirit !== undefined) parts.push(`Level 1 Spirit field: ${facts.level1Spirit}.`);
  if (facts.qualityStats.length)
    parts.push(`Raw quality stat IDs: ${facts.qualityStats.slice(0, 5).join("; ")}.`);
  return parts.join(" ").slice(0, 1500);
}

export function summarizeGroundUnique(facts: GroundUniqueFacts): string {
  const { item } = facts;
  const base = `PoB item data (not a simulation result). Base: ${item.baseType}; class: ${item.itemClass}; variants: ${item.variantCount}.`;
  // Do not flatten variant-specific/generated lines into active modifiers.
  if (item.variantCount > 1 || facts.generated)
    return `${base} Modifier variants/generation require the chosen item; no combined modifier claim.`;
  const mods = item.mods.filter((s) => s.trim()).slice(0, 8);
  return mods.length > 0
    ? `${base} Listed modifiers (sample): ${mods.join("; ")}`.slice(0, 1500)
    : base;
}
