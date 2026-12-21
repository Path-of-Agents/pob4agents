// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
  parseGemsLuaText,
  parseSkillQualityStatsLuaText,
} from "@pob4agents/game-data";
import { resolveGameDir } from "@pob4agents/lua-bridge";

export const SKIPPED_SKILLS_LUA_FILES: ReadonlySet<string> = new Set([
  "skillassets.lua",
  "minion.lua",
  "spectre.lua",
]);

export interface GemQualityLuaSource {
  readonly gems: readonly ParsedGemLuaEntry[];
  readonly skills: readonly ParsedSkillQualityEntry[];
}

export function loadGemQualitySource(params: {
  readonly engineDir?: string | undefined;
  readonly gemsLuaPath?: string | undefined;
  readonly skillsDir?: string | undefined;
}): GemQualityLuaSource {
  let gems: ParsedGemLuaEntry[] = [];
  const skills: ParsedSkillQualityEntry[] = [];

  const gemsCandidates: string[] = [];
  if (params.gemsLuaPath !== undefined) {
    gemsCandidates.push(params.gemsLuaPath);
  }
  if (params.engineDir !== undefined) {
    gemsCandidates.push(path.join(resolveGameDir(params.engineDir), "Data", "Gems.lua"));
  }
  for (const cand of gemsCandidates) {
    if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
      gems = parseGemsLuaText(fs.readFileSync(cand, "utf8"));
      if (gems.length > 0) {
        break;
      }
    }
  }

  const skillsDirCandidates: string[] = [];
  if (params.skillsDir !== undefined) {
    skillsDirCandidates.push(params.skillsDir);
  }
  if (params.engineDir !== undefined) {
    skillsDirCandidates.push(path.join(resolveGameDir(params.engineDir), "Data", "Skills"));
  }
  const skillsById = new Map<string, ParsedSkillQualityEntry>();
  let hasQualityStats = false;
  for (const dir of skillsDirCandidates) {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      continue;
    }
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".lua") && !SKIPPED_SKILLS_LUA_FILES.has(f.toLowerCase()))
      .sort();
    for (const f of files) {
      const parsed = parseSkillQualityStatsLuaText(fs.readFileSync(path.join(dir, f), "utf8"));
      for (const entry of parsed) {
        if (entry.qualityStats.length > 0 || entry.altQualityStats.length > 0) {
          hasQualityStats = true;
        }
        const existing = skillsById.get(entry.skillId);
        if (existing === undefined) {
          skillsById.set(entry.skillId, entry);
        } else {
          const needsQ = existing.qualityStats.length === 0 && entry.qualityStats.length > 0;
          const needsAlt =
            existing.altQualityStats.length === 0 && entry.altQualityStats.length > 0;
          if (needsQ || needsAlt) {
            skillsById.set(entry.skillId, {
              ...(needsQ ? entry : existing),
              qualityStats: needsQ ? entry.qualityStats : existing.qualityStats,
              altQualityStats: needsAlt ? entry.altQualityStats : existing.altQualityStats,
              ...(existing.baseTypeName !== undefined && entry.baseTypeName === undefined
                ? { baseTypeName: existing.baseTypeName }
                : {}),
              ...(existing.fromItem === true || entry.fromItem === true ? { fromItem: true } : {}),
            });
          }
        }
      }
    }
    if (hasQualityStats) {
      break;
    }
  }
  skills.push(...skillsById.values());
  return { gems, skills };
}
