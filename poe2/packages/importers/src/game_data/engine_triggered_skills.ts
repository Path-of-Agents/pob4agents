// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { isRecord } from "../shared/guards.js";
import {
  getGemGrantedEffectIds,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
} from "./gem_quality_parser.js";

export interface EngineTriggeredCatalogGem {
  readonly name: string;
  readonly isSupport: false;
  readonly gemId: "";
  readonly skillId: string;
  readonly variantId: "";
  readonly isItemGranted: true;
  readonly zhCn: string;
  readonly zhTw: string;
}

export interface MinimalCatalogGemSeed {
  readonly name: string;
  readonly isSupport: boolean;
  readonly skillId: string;
  readonly zhCn: string;
  readonly zhTw: string;
}

function readGemsJsonOverlay(filePath: string, target: Map<string, string>): void {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return;
  }
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!isRecord(parsed) || !isRecord(parsed.entries)) {
      return;
    }
    for (const [en, zh] of Object.entries(parsed.entries)) {
      const cleanEn = en.trim().toLowerCase();
      if (cleanEn.length === 0 || typeof zh !== "string") {
        continue;
      }
      const cleanZh = zh.trim();
      if (cleanZh.length > 0 && !target.has(cleanEn)) {
        target.set(cleanEn, cleanZh);
      }
    }
  } catch {
    // Ignore malformed optional locale overlays.
  }
}

/**
 * Identify player active skills defined in PoB2 `Data/Skills/other.lua` (e.g. Conqueror weapon
 * prefix triggered skills such as `TriggeredCraterFromEnduranceChargePlayer`) that are omitted
 * from `Data/Gems.lua` because they collide with a support gem name or are marked `hidden = true`.
 */
export function collectEngineOnlyTriggeredActiveSkills(
  luaGems: readonly ParsedGemLuaEntry[],
  luaSkills: readonly ParsedSkillQualityEntry[],
  existingActiveSkillIds: ReadonlySet<string>,
  existingActiveNamesLower: ReadonlySet<string>,
): readonly ParsedSkillQualityEntry[] {
  const gemLinkedSkillIds = new Set<string>();
  for (const gem of luaGems) {
    for (const effId of getGemGrantedEffectIds(gem)) {
      gemLinkedSkillIds.add(effId);
    }
  }

  const seenNames = new Set<string>();
  const out: ParsedSkillQualityEntry[] = [];
  for (const sk of luaSkills) {
    if (sk.support) {
      continue;
    }
    if (!sk.skillId.startsWith("Triggered") || !sk.skillId.endsWith("Player")) {
      continue;
    }
    if (gemLinkedSkillIds.has(sk.skillId) || existingActiveSkillIds.has(sk.skillId)) {
      continue;
    }
    const nameLow = sk.name.trim().toLowerCase();
    if (nameLow.length === 0 || existingActiveNamesLower.has(nameLow) || seenNames.has(nameLow)) {
      continue;
    }
    const types = sk.skillTypes ?? [];
    if (
      types.includes("SkillGrantedBySupport") ||
      !types.includes("InbuiltTrigger") ||
      !types.includes("Triggered")
    ) {
      continue;
    }
    if (sk.levels === undefined || Object.keys(sk.levels).length <= 1) {
      continue;
    }
    if (typeof sk.description !== "string" || sk.description.trim().length === 0) {
      continue;
    }
    seenNames.add(nameLow);
    out.push(sk);
  }
  return out;
}

/**
 * Synthesize `CatalogGemEntry`-compatible records for engine-only triggered active skills,
 * hydrating CN/TW names from existing catalog gems (e.g. same-name support gems) and optional
 * PoB2 `Data/poe2/zh-r{CN,TW}/gems.json` overlays.
 */
export function buildEngineOnlyTriggeredCatalogGems(
  existingGems: readonly MinimalCatalogGemSeed[],
  luaGems: readonly ParsedGemLuaEntry[],
  luaSkills: readonly ParsedSkillQualityEntry[],
  opts?: {
    readonly twDir?: string | null | undefined;
    readonly cnDir?: string | null | undefined;
    readonly engineDir?: string | undefined;
  },
): readonly EngineTriggeredCatalogGem[] {
  const existingActiveSkillIds = new Set<string>();
  const existingActiveNamesLower = new Set<string>();
  const zhCnByEnLower = new Map<string, string>();
  const zhTwByEnLower = new Map<string, string>();

  for (const g of existingGems) {
    const nameLow = g.name.trim().toLowerCase();
    if (!g.isSupport) {
      if (g.skillId.length > 0) {
        existingActiveSkillIds.add(g.skillId);
      }
      if (nameLow.length > 0) {
        existingActiveNamesLower.add(nameLow);
      }
    }
    if (nameLow.length > 0) {
      if (g.zhCn.trim().length > 0 && !zhCnByEnLower.has(nameLow)) {
        zhCnByEnLower.set(nameLow, g.zhCn.trim());
      }
      if (g.zhTw.trim().length > 0 && !zhTwByEnLower.has(nameLow)) {
        zhTwByEnLower.set(nameLow, g.zhTw.trim());
      }
    }
  }

  const skills = collectEngineOnlyTriggeredActiveSkills(
    luaGems,
    luaSkills,
    existingActiveSkillIds,
    existingActiveNamesLower,
  );
  if (skills.length === 0) {
    return [];
  }

  const cnDir =
    opts?.cnDir ??
    (opts?.engineDir !== undefined && opts.engineDir.trim().length > 0
      ? path.join(opts.engineDir, "Data", "poe2", "zh-rCN")
      : null);
  const twDir =
    opts?.twDir ??
    (opts?.engineDir !== undefined && opts.engineDir.trim().length > 0
      ? path.join(opts.engineDir, "Data", "poe2", "zh-rTW")
      : null);
  if (cnDir !== null) {
    readGemsJsonOverlay(path.join(cnDir, "gems.json"), zhCnByEnLower);
  }
  if (twDir !== null) {
    readGemsJsonOverlay(path.join(twDir, "gems.json"), zhTwByEnLower);
  }

  return skills.map((sk) => {
    const nameLow = sk.name.trim().toLowerCase();
    return {
      name: sk.name.trim(),
      isSupport: false,
      gemId: "",
      skillId: sk.skillId,
      variantId: "",
      isItemGranted: true,
      zhCn: zhCnByEnLower.get(nameLow) ?? "",
      zhTw: zhTwByEnLower.get(nameLow) ?? "",
    };
  });
}

export interface EnrichedTranslatorGem extends MinimalCatalogGemSeed {
  readonly gemId: string;
  readonly variantId: string;
  readonly isItemGranted: boolean;
  readonly baseTypeName?: string | undefined;
  readonly gameId?: string | undefined;
}

/**
 * Enrich catalog gems with PoB2 engine `baseTypeName`/`gameId` metadata and append engine-only
 * `Data/Skills/other.lua` triggered active skills (e.g. Conqueror weapon prefix `Crater`).
 */
export function enrichCatalogGemsFromEngineLua<T extends EnrichedTranslatorGem>(
  rawGems: readonly T[],
  luaGems: readonly ParsedGemLuaEntry[],
  luaSkills: readonly ParsedSkillQualityEntry[],
  opts?: {
    readonly twDir?: string | null | undefined;
    readonly cnDir?: string | null | undefined;
  },
): readonly EnrichedTranslatorGem[] {
  const baseTypeBySkillId = new Map<string, string>();
  const gameIdByGemId = new Map<string, string>();
  const gameIdBySkillId = new Map<string, string>();
  for (const sk of luaSkills) {
    if (sk.fromItem === true && sk.baseTypeName !== undefined && sk.baseTypeName.length > 0) {
      baseTypeBySkillId.set(sk.skillId, sk.baseTypeName);
    }
  }
  for (const lg of luaGems) {
    if (lg.gameId !== undefined && lg.gameId.length > 0) {
      gameIdByGemId.set(lg.gemId, lg.gameId);
      if (!gameIdBySkillId.has(lg.grantedEffectId)) {
        gameIdBySkillId.set(lg.grantedEffectId, lg.gameId);
      }
    }
  }
  const extraTriggered = buildEngineOnlyTriggeredCatalogGems(rawGems, luaGems, luaSkills, opts);
  const enriched: readonly EnrichedTranslatorGem[] =
    baseTypeBySkillId.size > 0 || gameIdByGemId.size > 0
      ? rawGems.map((g) => {
          const baseTypeName = baseTypeBySkillId.get(g.skillId);
          const gameId = gameIdByGemId.get(g.gemId) ?? gameIdBySkillId.get(g.skillId);
          if (baseTypeName === undefined && gameId === undefined) {
            return g;
          }
          return {
            ...g,
            ...(baseTypeName !== undefined ? { baseTypeName } : {}),
            ...(gameId !== undefined ? { gameId } : {}),
          };
        })
      : rawGems;
  return extraTriggered.length > 0 ? [...enriched, ...extraTriggered] : enriched;
}
