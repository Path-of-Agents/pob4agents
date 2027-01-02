// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  foldHan,
  isRecord,
  normalizeLookupKey,
  ownValue,
  readOptionalString,
} from "@pob4agents/core";
import type {
  BloodmarkedModRecord,
  CatalogGemEntry,
  CharmEmpowermentRecord,
  CraftL10nCatalog,
  ModPoolSummaryEntry,
  RuneInstillData,
  WegameCnStatPatchCatalog,
} from "@pob4agents/game-data";
import {
  buildFactCardIndex,
  buildGemQualityRulesFromLua,
  buildPoe2ReferenceIndex,
  buildTabletRelicZhToEnMap,
  type CompanionRecord,
  EMPTY_COOKBOOK_RUNTIME_BUNDLE,
  EMPTY_POE2_REFERENCE_INDEX,
  expandActiveBasePrefixCandidates,
  type FactCardIndex,
  type GemQualityRuleRecord,
  type GemQualityRulesFilterOptions,
  type ParsedGemLuaEntry,
  type ParsedSkillQualityEntry,
  POE2_BASE_RENAME_PAIRS,
  type Poe2ReferenceIndex,
  parseGemsFromWegamePayload,
  parseModsViewSummary,
  parseQuestRewardsLuaText,
  parseRuneInstillJson,
  parseSpectresLuaText,
  parseWegameCnStatPatchJson,
  type QuestRewardRecord,
  RELIC_BASES,
  TABLET_BASES,
  TABLET_UNIQUES,
  type UniqueItemRecord,
} from "@pob4agents/game-data";
import {
  loadQuestRewardsDualAbi,
  locatePoe2Assets,
  type Poe2AssetLocations,
  resolveGameDir,
} from "@pob4agents/lua-bridge";
import type { CookbookRuntimeBundle, Trade2Realm } from "@pob4agents/schema";
import { clearByIdRegionsCache } from "./data_query_tree_by_id_scan.js";
import {
  loadEngineBloodmarkedMods,
  loadEngineCharmEmpowerments,
  loadEngineRenamedBases,
  loadTreeQuestRewardRecords,
  treeQuestNodesToRewardRecords,
} from "./engine_data_loaders.js";
import { loadGemQualitySource, SKIPPED_SKILLS_LUA_FILES } from "./gem_quality_loader.js";
import { loadEngineUniques } from "./generated_uniques_loader.js";
import { clearGzJsonCache, readCachedJsonFileSync } from "./gz_json_cache.js";
import {
  isBundledSsotDataDir,
  parseCookbookRuntimeBundleFast,
  parseFactCardsFast,
  parsePoe2ReferenceBundleFast,
} from "./ssot_fast_load.js";
import { clearRuntimeZhTwCache } from "./zh_tw_runtime.js";

export { SKIPPED_SKILLS_LUA_FILES };

export interface MissingTranslationEntry {
  readonly kind: "stat" | "base" | "unique" | "gem" | "rune";
  readonly idOrKey: string;
  readonly realm: Trade2Realm;
  readonly fallbackEn: string;
}

export interface GameDataStoreOptions {
  readonly assetsDir?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly engineDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly l10nDir?: string | undefined;
  readonly spectresLuaPath?: string | undefined;
  readonly questRewardsLuaPath?: string | undefined;
  readonly modBloodmarkedLuaPath?: string | undefined;
  readonly renamedBasesLuaPath?: string | undefined;
  readonly charmEmpowermentsLuaPath?: string | undefined;
  readonly gemsLuaPath?: string | undefined;
  readonly skillsDir?: string | undefined;
}

function applyBaseRenameAliases(
  baseToSlug: Record<string, string>,
  renamedBases?: Readonly<Record<string, string>>,
): void {
  for (const [legacy, current] of POE2_BASE_RENAME_PAIRS) {
    const legacySlug = ownValue(baseToSlug, legacy);
    const currentSlug = ownValue(baseToSlug, current);
    if (legacySlug !== undefined && currentSlug === undefined) {
      baseToSlug[current] = legacySlug;
    } else if (currentSlug !== undefined && legacySlug === undefined) {
      baseToSlug[legacy] = currentSlug;
    }
  }
  if (renamedBases !== undefined) {
    for (const [legacy, current] of Object.entries(renamedBases)) {
      const currentSlug = ownValue(baseToSlug, current);
      if (currentSlug !== undefined && ownValue(baseToSlug, legacy) === undefined) {
        baseToSlug[legacy] = currentSlug;
      }
    }
  }
}

function readJsonFileSync(filePath: string): unknown {
  return readCachedJsonFileSync(filePath);
}

/**
 * Unified L1 lazy/cached read-only PoE2 game-data store over SSOT `locatePoe2Assets()`.
 */
export class GameDataStore {
  readonly dataDir: string;
  readonly assets: Poe2AssetLocations | null;
  private readonly isBundledSsot: boolean;
  readonly engineDir: string | undefined;
  readonly runtimeDir: string | undefined;
  readonly env: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly l10nDir: string | undefined;
  private readonly spectresLuaPath: string | undefined;
  private readonly questRewardsLuaPath: string | undefined;
  private readonly modBloodmarkedLuaPath: string | undefined;
  private readonly renamedBasesLuaPath: string | undefined;
  private readonly charmEmpowermentsLuaPath: string | undefined;
  readonly gemsLuaPath: string | undefined;
  readonly skillsDir: string | undefined;

  private factIndexCache: FactCardIndex | null = null;
  private cookbookCache: CookbookRuntimeBundle | null = null;
  private referenceIndexCache: Poe2ReferenceIndex | null = null;
  private craftL10nCache: CraftL10nCatalog | null = null;
  private enBasesCache: Readonly<Record<string, string>> | null = null;
  private runeInstillCache: RuneInstillData | null = null;
  private wegameCnStatPatchCache: WegameCnStatPatchCatalog | null = null;
  private gemsCache: readonly CatalogGemEntry[] | null = null;
  private modSummaryCache: readonly ModPoolSummaryEntry[] | null = null;
  private companionsCache: readonly CompanionRecord[] | null = null;
  private questRewardsCache: readonly QuestRewardRecord[] | null = null;
  private bloodmarkedModsCache: readonly BloodmarkedModRecord[] | null = null;
  private renamedBasesCache: Readonly<Record<string, string>> | null = null;
  private charmEmpowermentsCache: readonly CharmEmpowermentRecord[] | null = null;
  private charmEmpowermentsByKeyCache: ReadonlyMap<string, CharmEmpowermentRecord> | null = null;
  private gemQualitySourceCache: {
    readonly gems: readonly ParsedGemLuaEntry[];
    readonly skills: readonly ParsedSkillQualityEntry[];
  } | null = null;
  private uniquesCache: readonly UniqueItemRecord[] | null = null;

  constructor(options: GameDataStoreOptions = {}) {
    if (options.dataDir !== undefined && options.dataDir.trim().length > 0) {
      this.dataDir = path.resolve(options.dataDir);
      this.assets = null;
    } else {
      const located = locatePoe2Assets({ assetsDir: options.assetsDir });
      this.assets = located;
      this.dataDir = located.dataDir;
    }
    this.isBundledSsot = isBundledSsotDataDir(this.dataDir, this.assets);
    this.engineDir = options.engineDir;
    this.runtimeDir = options.runtimeDir;
    this.env = options.env;
    this.l10nDir = options.l10nDir;
    this.spectresLuaPath = options.spectresLuaPath;
    this.questRewardsLuaPath = options.questRewardsLuaPath;
    this.modBloodmarkedLuaPath = options.modBloodmarkedLuaPath;
    this.renamedBasesLuaPath = options.renamedBasesLuaPath;
    this.charmEmpowermentsLuaPath = options.charmEmpowermentsLuaPath;
    this.gemsLuaPath = options.gemsLuaPath;
    this.skillsDir = options.skillsDir;
  }

  getFactCardIndex(): FactCardIndex {
    if (this.factIndexCache !== null) {
      return this.factIndexCache;
    }
    const raw = fs.readFileSync(path.join(this.dataDir, "mechanics_facts.json"), "utf8");
    const cards = parseFactCardsFast(raw, this.isBundledSsot);
    this.factIndexCache = buildFactCardIndex(cards);
    return this.factIndexCache;
  }

  getCookbookBundle(): CookbookRuntimeBundle {
    if (this.cookbookCache !== null) {
      return this.cookbookCache;
    }
    const filePath = path.join(this.dataDir, "mechanics_cookbook.json.gz");
    if (!fs.existsSync(filePath)) {
      this.cookbookCache = EMPTY_COOKBOOK_RUNTIME_BUNDLE;
      return this.cookbookCache;
    }
    const raw = readJsonFileSync(filePath);
    this.cookbookCache = parseCookbookRuntimeBundleFast(raw, this.isBundledSsot);
    return this.cookbookCache;
  }

  getReferenceIndex(): Poe2ReferenceIndex {
    if (this.referenceIndexCache !== null) {
      return this.referenceIndexCache;
    }
    const filePath = path.join(this.dataDir, "poe2db_reference.json.gz");
    if (!fs.existsSync(filePath)) {
      this.referenceIndexCache = EMPTY_POE2_REFERENCE_INDEX;
      return this.referenceIndexCache;
    }
    const raw = readJsonFileSync(filePath);
    const bundle = parsePoe2ReferenceBundleFast(raw, this.isBundledSsot);
    this.referenceIndexCache = buildPoe2ReferenceIndex(bundle);
    return this.referenceIndexCache;
  }

  getEnBases(): Readonly<Record<string, string>> {
    if (this.enBasesCache !== null) {
      return this.enBasesCache;
    }
    const out: Record<string, string> = {};
    const filePath = path.join(this.dataDir, "poe2_en_bases.json.gz");
    if (fs.existsSync(filePath)) {
      const raw = readJsonFileSync(filePath);
      if (isRecord(raw)) {
        for (const [k, v] of Object.entries(raw)) {
          if (typeof v === "string") {
            out[k] = v;
          }
        }
      }
    }
    // Bidirectional 0.5.5 <-> 1.0 base rename aliases + Data/RenamedBases_1_0.lua legacy aliases.
    applyBaseRenameAliases(out, this.getRenamedBases());
    // #34-B6: Always include all 8 Tablet bases & 7 Relic bases.
    for (const t of TABLET_BASES) {
      out[t.canonicalEn] = t.slug;
    }
    for (const r of RELIC_BASES) {
      out[r.canonicalEn] = r.slug;
    }
    this.enBasesCache = out;
    return out;
  }

  getCraftL10n(): CraftL10nCatalog {
    if (this.craftL10nCache !== null) {
      return this.craftL10nCache;
    }
    const baseToSlug: Record<string, string> = { ...this.getEnBases() };
    const zhToBase: Record<string, string> = {};
    const zhToBasesMap = new Map<string, string[]>();
    const zhStatTemplates: Record<string, string> = {};
    let version = "1.0.0";

    const addZhBaseCandidate = (rawZh: string, rawEn: string, overwritePrimary = false): void => {
      const cleanZh = rawZh.trim();
      const cleanEn = rawEn.trim();
      if (cleanZh.length === 0 || cleanEn.length === 0) {
        return;
      }
      if (overwritePrimary || ownValue(zhToBase, cleanZh) === undefined) {
        zhToBase[cleanZh] = cleanEn;
      }
      const list = zhToBasesMap.get(cleanZh);
      if (list === undefined) {
        zhToBasesMap.set(cleanZh, [cleanEn]);
      } else if (!list.includes(cleanEn)) {
        list.push(cleanEn);
      }
    };

    const filePath = path.join(this.dataDir, "poe2_craft_l10n.json.gz");
    if (fs.existsSync(filePath)) {
      const raw = readJsonFileSync(filePath);
      if (isRecord(raw)) {
        version = readOptionalString(raw, "version") ?? version;
        if (isRecord(raw.base_to_slug)) {
          for (const [k, v] of Object.entries(raw.base_to_slug)) {
            if (typeof v === "string") baseToSlug[k] = v;
          }
        }
        if (isRecord(raw.zh_to_base)) {
          for (const [k, v] of Object.entries(raw.zh_to_base)) {
            if (typeof v === "string") addZhBaseCandidate(k, v, true);
          }
        }
        if (isRecord(raw.zh_stat_templates)) {
          for (const [k, v] of Object.entries(raw.zh_stat_templates)) {
            if (typeof v === "string") zhStatTemplates[k] = v;
          }
        }
      }
    }
    // Also synthesize base rename aliases when base_to_slug comes solely from poe2_craft_l10n.json.gz.
    applyBaseRenameAliases(baseToSlug, this.getRenamedBases());
    // #34-B6 overlay: ensure all 8 Tablet bases & 7 Relic bases tri-realm names resolve.
    for (const [zh, en] of Object.entries(buildTabletRelicZhToEnMap())) {
      addZhBaseCandidate(zh, en, true);
      addZhBaseCandidate(foldHan(zh), en, true);
    }
    // Overlay official CN base names from wegame_cn_stat_patch so `data base <cn> --realm cn`
    // and WeGame translation preserve EVERY canonical EN base per CN name (including homonyms
    // such as `华饰手套` -> `Embellished Gloves` | `Adorned Gloves`).
    for (const [en, cn] of Object.entries(this.getWegameCnStatPatch().baseEnToCn)) {
      const cleanEn = en.trim();
      const cleanCn = cn.trim();
      if (cleanEn.length === 0 || cleanCn.length === 0) {
        continue;
      }
      addZhBaseCandidate(cleanCn, cleanEn, false);
      const folded = foldHan(cleanCn);
      if (folded.length > 0) {
        addZhBaseCandidate(folded, cleanEn, false);
      }
    }
    const zhToBases: Record<string, readonly string[]> = Object.fromEntries(zhToBasesMap);
    this.craftL10nCache = { version, baseToSlug, zhToBase, zhToBases, zhStatTemplates };
    return this.craftL10nCache;
  }

  getRuneInstillData(): RuneInstillData {
    if (this.runeInstillCache !== null) {
      return this.runeInstillCache;
    }
    const filePath = path.join(this.dataDir, "rune_instill_catalog.json.gz");
    this.runeInstillCache = fs.existsSync(filePath)
      ? parseRuneInstillJson(readJsonFileSync(filePath))
      : parseRuneInstillJson({});
    return this.runeInstillCache;
  }

  getWegameCnStatPatch(): WegameCnStatPatchCatalog {
    if (this.wegameCnStatPatchCache !== null) {
      return this.wegameCnStatPatchCache;
    }
    const filePath = path.join(this.dataDir, "wegame_cn_stat_patch.json.gz");
    this.wegameCnStatPatchCache = fs.existsSync(filePath)
      ? parseWegameCnStatPatchJson(readJsonFileSync(filePath))
      : parseWegameCnStatPatchJson({});
    return this.wegameCnStatPatchCache;
  }

  getGems(): readonly CatalogGemEntry[] {
    if (this.gemsCache !== null) {
      return this.gemsCache;
    }
    const filePath = path.join(this.dataDir, "wegame_runes_gems.json.gz");
    this.gemsCache = fs.existsSync(filePath)
      ? parseGemsFromWegamePayload(readJsonFileSync(filePath))
      : [];
    return this.gemsCache;
  }

  getModSummaries(): readonly ModPoolSummaryEntry[] {
    if (this.modSummaryCache !== null) {
      return this.modSummaryCache;
    }
    const filePath = path.join(this.dataDir, "modsview_weights.json.gz");
    this.modSummaryCache = fs.existsSync(filePath)
      ? parseModsViewSummary(readJsonFileSync(filePath))
      : [];
    return this.modSummaryCache;
  }

  getCompanions(): readonly CompanionRecord[] {
    if (this.companionsCache !== null) {
      return this.companionsCache;
    }
    const candidates: string[] = [];
    if (this.spectresLuaPath !== undefined) {
      candidates.push(this.spectresLuaPath);
    }
    if (this.engineDir !== undefined) {
      candidates.push(path.join(resolveGameDir(this.engineDir), "Data", "Spectres.lua"));
    }
    for (const cand of candidates) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        const parsed = parseSpectresLuaText(fs.readFileSync(cand, "utf8"));
        if (parsed.length > 0) {
          this.companionsCache = parsed;
          return parsed;
        }
      }
    }
    this.companionsCache = [];
    return this.companionsCache;
  }

  getQuestRewards(): readonly QuestRewardRecord[] {
    if (this.questRewardsCache !== null) {
      return this.questRewardsCache;
    }
    if (
      this.questRewardsLuaPath !== undefined &&
      fs.existsSync(this.questRewardsLuaPath) &&
      fs.statSync(this.questRewardsLuaPath).isFile()
    ) {
      const parsed = parseQuestRewardsLuaText(fs.readFileSync(this.questRewardsLuaPath, "utf8"));
      if (parsed.length > 0) {
        this.questRewardsCache = parsed;
        return parsed;
      }
    }

    if (this.engineDir !== undefined && this.engineDir.trim().length > 0) {
      const nativeDual = loadQuestRewardsDualAbi(this.engineDir, {
        dataDir: this.dataDir,
        assetsDir: this.assets?.assetsRoot,
        allowBundledFallback: false,
      });
      if (nativeDual?.mode === "tree_nodes") {
        if (nativeDual.treeNodes !== undefined && nativeDual.treeNodes.length > 0) {
          this.questRewardsCache = treeQuestNodesToRewardRecords(nativeDual.treeNodes);
          return this.questRewardsCache;
        }
        const bundledRecords =
          this.questRewardsLuaPath === undefined
            ? loadTreeQuestRewardRecords({
                engineDir: this.engineDir,
                dataDir: this.dataDir,
                assetsDir: this.assets?.assetsRoot,
                allowBundledFallback: true,
              })
            : [];
        this.questRewardsCache = bundledRecords;
        return this.questRewardsCache;
      }

      const engineQuestPath = path.join(resolveGameDir(this.engineDir), "Data", "QuestRewards.lua");
      if (fs.existsSync(engineQuestPath) && fs.statSync(engineQuestPath).isFile()) {
        const parsed = parseQuestRewardsLuaText(fs.readFileSync(engineQuestPath, "utf8"));
        if (parsed.length > 0) {
          this.questRewardsCache = parsed;
          return parsed;
        }
      }
    }

    // Dual-ABI v0.27.0+ fallback: extract 19 isQuestReward=true passive nodes from TreeData/1_0/tree.lua
    // (or bundled tree_1_0.lua.gz when no explicit QuestRewards.lua override was requested).
    const fromTree = loadTreeQuestRewardRecords({
      engineDir: this.engineDir,
      dataDir: this.dataDir,
      assetsDir: this.assets?.assetsRoot,
      allowBundledFallback: this.questRewardsLuaPath === undefined,
    });
    this.questRewardsCache = fromTree;
    return this.questRewardsCache;
  }

  getBloodmarkedMods(): readonly BloodmarkedModRecord[] {
    if (this.bloodmarkedModsCache !== null) {
      return this.bloodmarkedModsCache;
    }
    this.bloodmarkedModsCache = loadEngineBloodmarkedMods(
      this.engineDir,
      this.modBloodmarkedLuaPath,
    );
    return this.bloodmarkedModsCache;
  }

  getRenamedBases(): Readonly<Record<string, string>> {
    if (this.renamedBasesCache !== null) {
      return this.renamedBasesCache;
    }
    this.renamedBasesCache = loadEngineRenamedBases(this.engineDir, this.renamedBasesLuaPath);
    return this.renamedBasesCache;
  }

  getCharmEmpowerments(): readonly CharmEmpowermentRecord[] {
    if (this.charmEmpowermentsCache !== null) {
      return this.charmEmpowermentsCache;
    }
    this.charmEmpowermentsCache = loadEngineCharmEmpowerments(
      this.engineDir,
      this.charmEmpowermentsLuaPath,
    );
    return this.charmEmpowermentsCache;
  }

  lookupCharmEmpowerment(nameOrBase: string): CharmEmpowermentRecord | null {
    const key = nameOrBase.trim().toLowerCase();
    if (key.length === 0) {
      return null;
    }
    if (this.charmEmpowermentsByKeyCache === null) {
      const map = new Map<string, CharmEmpowermentRecord>();
      for (const entry of this.getCharmEmpowerments()) {
        map.set(entry.charmKey, entry);
      }
      this.charmEmpowermentsByKeyCache = map;
    }
    return this.charmEmpowermentsByKeyCache.get(key) ?? null;
  }

  private ensureGemQualitySource(): {
    readonly gems: readonly ParsedGemLuaEntry[];
    readonly skills: readonly ParsedSkillQualityEntry[];
  } {
    if (this.gemQualitySourceCache !== null) {
      return this.gemQualitySourceCache;
    }
    this.gemQualitySourceCache = loadGemQualitySource({
      engineDir: this.engineDir,
      gemsLuaPath: this.gemsLuaPath,
      skillsDir: this.skillsDir,
    });
    return this.gemQualitySourceCache;
  }

  getGemLuaSource(): {
    readonly gems: readonly ParsedGemLuaEntry[];
    readonly skills: readonly ParsedSkillQualityEntry[];
  } {
    return this.ensureGemQualitySource();
  }

  /**
   * Dynamically parse PoB2 runtime `Data/Gems.lua` + `Data/Skills/*.lua` to extract
   * gem `qualityStats` and integer quality breakpoint rules (~159+ rules in 0.5.5, zero 1.0 hardcoding).
   */
  getGemQualityRules(options: GemQualityRulesFilterOptions = {}): readonly GemQualityRuleRecord[] {
    const src = this.ensureGemQualitySource();
    return buildGemQualityRulesFromLua(src.gems, src.skills, options);
  }

  getUniques(): readonly UniqueItemRecord[] {
    if (this.uniquesCache !== null) {
      return this.uniquesCache;
    }
    const out: UniqueItemRecord[] = TABLET_UNIQUES.map((u) => ({
      name: u.canonicalEn,
      baseType: u.canonicalBase,
      itemClass: "Tablet",
      mods: [u.riskNote],
    }));

    if (this.engineDir !== undefined) {
      out.push(...loadEngineUniques(this.engineDir));
    }
    this.uniquesCache = out;
    return out;
  }

  resolveLocalizedStatWithFallback(
    statId: string,
    realm: Trade2Realm,
    localizedById: ReadonlyMap<string, string>,
    englishById: ReadonlyMap<string, string>,
    missingReport: MissingTranslationEntry[],
  ): string {
    const local = localizedById.get(statId);
    if (local !== undefined && local.trim().length > 0) {
      return local;
    }
    const en = englishById.get(statId) ?? statId;
    if (realm !== "intl") {
      missingReport.push({ kind: "stat", idOrKey: statId, realm, fallbackEn: en });
    }
    return en;
  }

  resolveBaseName(rawName: string): { readonly canonicalEn: string; readonly slug: string } | null {
    const trimmed = rawName.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const l10n = this.getCraftL10n();
    for (const candidate of expandActiveBasePrefixCandidates(trimmed)) {
      const hit = resolveBaseNameInCatalog(candidate, l10n);
      if (hit !== null) {
        return hit;
      }
    }
    return null;
  }
}

export function resolveBaseNameInCatalog(
  candidate: string,
  l10n: CraftL10nCatalog,
): { readonly canonicalEn: string; readonly slug: string } | null {
  const directSlug = ownValue(l10n.baseToSlug, candidate);
  if (directSlug !== undefined) {
    return { canonicalEn: candidate, slug: directSlug };
  }
  const zhEn = ownValue(l10n.zhToBase, candidate) ?? ownValue(l10n.zhToBase, foldHan(candidate));
  if (zhEn !== undefined) {
    return { canonicalEn: zhEn, slug: ownValue(l10n.baseToSlug, zhEn) ?? "" };
  }
  const norm = normalizeLookupKey(candidate);
  for (const [enName, slug] of Object.entries(l10n.baseToSlug)) {
    if (normalizeLookupKey(enName) === norm) {
      return { canonicalEn: enName, slug };
    }
  }
  return null;
}

const STORE_CACHE = new Map<string, GameDataStore>();

export function getGameDataStore(options: GameDataStoreOptions = {}): GameDataStore {
  const key = JSON.stringify([
    options.assetsDir ?? "",
    options.dataDir ?? "",
    options.engineDir ?? "",
    options.runtimeDir ?? "",
    options.env?.POB2_CACHE_DIR ?? "",
    options.env?.POB2_RUNTIME_DIR ?? "",
    options.env?.POB2_HOME ?? "",
    options.l10nDir ?? "",
    options.spectresLuaPath ?? "",
    options.questRewardsLuaPath ?? "",
    options.modBloodmarkedLuaPath ?? "",
    options.renamedBasesLuaPath ?? "",
    options.charmEmpowermentsLuaPath ?? "",
    options.gemsLuaPath ?? "",
    options.skillsDir ?? "",
  ]);
  const existing = STORE_CACHE.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const created = new GameDataStore(options);
  STORE_CACHE.set(key, created);
  return created;
}

export function clearGameDataStoreCache(): void {
  STORE_CACHE.clear();
  clearByIdRegionsCache();
  clearGzJsonCache();
  clearRuntimeZhTwCache();
}
