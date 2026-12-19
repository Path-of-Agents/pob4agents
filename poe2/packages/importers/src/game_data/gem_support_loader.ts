// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { resolveGameDir } from "@pob4agents/lua-bridge";
import {
  type ParsedGemSupportEntry,
  type ParsedSkillSupportEntry,
  type ParsedSupportLuaCatalog,
  parseGemsSupportLuaText,
  parseSkillsSupportLuaText,
} from "./gem_support_parser.js";
import { type GameDataStore, SKIPPED_SKILLS_LUA_FILES } from "./store.js";

const SUPPORT_CATALOG_CACHE = new WeakMap<GameDataStore, ParsedSupportLuaCatalog>();

/**
 * Load and cache parsed `Data/Gems.lua` + `Data/Skills/*.lua` support metadata tied to a
 * `GameDataStore` instance lifetime (automatically released on `clearGameDataStoreCache()`).
 */
export function getSupportLuaCatalog(store: GameDataStore): ParsedSupportLuaCatalog {
  const cached = SUPPORT_CATALOG_CACHE.get(store);
  if (cached !== undefined) {
    return cached;
  }

  let gems: ParsedGemSupportEntry[] = [];
  let gemsLuaFound = false;
  const gemsCandidates: string[] = [];
  if (store.gemsLuaPath !== undefined) {
    gemsCandidates.push(store.gemsLuaPath);
  }
  if (store.engineDir !== undefined) {
    gemsCandidates.push(path.join(resolveGameDir(store.engineDir), "Data", "Gems.lua"));
    gemsCandidates.push(path.join(path.resolve(store.engineDir), "Data", "Gems.lua"));
  }
  for (const cand of gemsCandidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      gemsLuaFound = true;
      gems = parseGemsSupportLuaText(fs.readFileSync(cand, "utf8"));
      if (gems.length > 0) {
        break;
      }
    }
  }

  const skillsDirCandidates: string[] = [];
  if (store.skillsDir !== undefined) {
    skillsDirCandidates.push(store.skillsDir);
  }
  if (store.engineDir !== undefined) {
    skillsDirCandidates.push(path.join(resolveGameDir(store.engineDir), "Data", "Skills"));
    skillsDirCandidates.push(path.join(path.resolve(store.engineDir), "Data", "Skills"));
  }

  const skillsById = new Map<string, ParsedSkillSupportEntry>();
  let skillsLuaFileCount = 0;
  for (const dir of skillsDirCandidates) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      continue;
    }
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".lua") && !SKIPPED_SKILLS_LUA_FILES.has(f.toLowerCase()))
      .sort();
    for (const file of files) {
      skillsLuaFileCount += 1;
      const parsed = parseSkillsSupportLuaText(fs.readFileSync(path.join(dir, file), "utf8"));
      for (const entry of parsed) {
        // Match Lua `skills[id] = ...` last-wins semantics across and within files.
        skillsById.set(entry.skillId, entry);
      }
    }
    if (skillsById.size > 0) {
      break;
    }
  }

  const catalog: ParsedSupportLuaCatalog = {
    gems,
    skillsById,
    gemsLuaFound,
    skillsLuaFileCount,
  };
  SUPPORT_CATALOG_CACHE.set(store, catalog);
  return catalog;
}
