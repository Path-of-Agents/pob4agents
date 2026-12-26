// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import { escapeRegExp } from "@pob4agents/core";
import {
  evaluateFactCardAssertionValue,
  type FactCard,
  type FactCardProbeAssertion,
  type FactCardProbeOutcome,
  type FactCardProbeRunner,
  type FactCardSelfCheckStatus,
  type GroundRiskOverrideHook,
  type GroundVerificationReport,
  getFactCardProbeAssertions,
  getGround10RiskMeta,
  parseClassesFromTreeLua,
  parseTreeVersionTuple,
  type VerifiedFactCardEntry,
} from "@pob4agents/game-data";
import {
  detectLatestTreeVersion,
  findTreeLua,
  parseClassSpecsFromLua,
  probeTree10OverlayAvailability,
  resolveGameDir,
} from "@pob4agents/lua-bridge";
import { type GameDataStore, type GameDataStoreOptions, getGameDataStore } from "./store.js";

export interface VerifyGroundFactCardsOptions extends GameDataStoreOptions {
  readonly slugs?: readonly string[] | undefined;
  readonly category?: string | null | undefined;
  readonly activeEnginePatch?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly riskHook?: GroundRiskOverrideHook | undefined;
  readonly store?: GameDataStore | undefined;
}

interface EngineTreeLookupOptions {
  readonly assetsDir?: string | undefined;
  readonly runtimeDir?: string | undefined;
  readonly cacheDir?: string | undefined;
  readonly execPath?: string | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

interface TreeClassCountSnapshot {
  readonly playableCount: number;
  readonly rawCount: number;
}

const MANIFEST_VER_RE = /<Version\b[^>]*\bnumber\s*=\s*["']([^"']+)["']/i;

interface CachedPatchProbeEntry {
  readonly signature: string;
  readonly value: string | null;
}

interface CachedMiscProbeEntry {
  readonly signature: string;
  readonly value: boolean;
}

const ENGINE_PATCH_PROBE_CACHE = new Map<string, CachedPatchProbeEntry>();
const PRE_UNPACK_MISC_CACHE = new Map<string, CachedMiscProbeEntry>();

function statStamp(filePath: string): string {
  try {
    const st = fs.statSync(filePath);
    return `${st.isDirectory() ? "d" : "f"}:${st.size}:${st.mtimeMs}`;
  } catch {
    return "0";
  }
}

function normalizePatchArg(patch: string | null | undefined): string | null {
  if (patch === undefined || patch === null) {
    return null;
  }
  const trimmed = patch.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function detectEnginePatchFromDir(
  engineDir: string | undefined,
  allowOverlay?: false,
  treeOptions?: EngineTreeLookupOptions | undefined,
): string | null {
  if (engineDir === undefined || engineDir.trim().length === 0) {
    return null;
  }
  const resolvedRoot = path.resolve(engineDir.trim());
  const effectiveEnv = treeOptions?.env ?? process.env;
  const overlayDisabled = effectiveEnv.POB2_DISABLE_TREE_1_0_OVERLAY ?? "";
  const explicitOverlayEnvPath = effectiveEnv.POB2_TREE_1_0_LUA_PATH?.trim() ?? "";
  const cacheDirKey = treeOptions?.cacheDir ?? effectiveEnv.POB2_CACHE_DIR ?? "";
  const execPathKey = treeOptions?.execPath ?? "";
  const overlayProbe =
    allowOverlay === false
      ? null
      : probeTree10OverlayAvailability({
          engineDir,
          assetsDir: treeOptions?.assetsDir,
          runtimeDir: treeOptions?.runtimeDir,
          cacheDir: treeOptions?.cacheDir,
          execPath: treeOptions?.execPath,
          env: effectiveEnv,
        });
  const cacheKey = [
    resolvedRoot,
    allowOverlay === false ? "native" : "overlay",
    overlayDisabled,
    explicitOverlayEnvPath,
    cacheDirKey,
    execPathKey,
    treeOptions?.runtimeDir ?? "",
    treeOptions?.assetsDir ?? "",
    overlayProbe?.source ?? "",
    overlayProbe?.filePath ?? "",
  ].join("\0");
  try {
    const gameDir = resolveGameDir(engineDir);
    const sig = [
      statStamp(path.join(gameDir, "TreeData")),
      statStamp(path.join(gameDir, "TreeData", "1_0", "tree.lua")),
      statStamp(path.join(gameDir, "TreeData", "0_5", "tree.lua")),
      statStamp(path.join(gameDir, "manifest.xml")),
      overlayProbe !== null ? statStamp(overlayProbe.filePath) : "none",
      explicitOverlayEnvPath.length > 0 ? statStamp(path.resolve(explicitOverlayEnvPath)) : "none",
    ].join("|");
    const cached = ENGINE_PATCH_PROBE_CACHE.get(cacheKey);
    if (cached !== undefined && cached.signature === sig) {
      return cached.value;
    }

    const findOpts =
      allowOverlay === false ? { ...treeOptions, allowOverlay: false as const } : treeOptions;
    const detectedVersion = detectLatestTreeVersion(engineDir, findOpts);
    let result: string | null = null;
    if (detectedVersion !== null) {
      const tuple = parseTreeVersionTuple(detectedVersion);
      result = tuple !== null ? `${tuple[0]}.${tuple[1]}` : detectedVersion;
    } else {
      const manifestPath = path.join(gameDir, "manifest.xml");
      if (fs.existsSync(manifestPath) && fs.statSync(manifestPath).isFile()) {
        const txt = fs.readFileSync(manifestPath, "utf8");
        const vm = MANIFEST_VER_RE.exec(txt);
        if (vm?.[1] !== undefined && vm[1].trim().length > 0) {
          result = vm[1].trim();
        }
      }
    }
    ENGINE_PATCH_PROBE_CACHE.set(cacheKey, { signature: sig, value: result });
    return result;
  } catch {
    return null;
  }
}

/**
 * Count playable classes in `TreeData/<ver>/tree.lua` by selecting unique `classId`s
 * that define at least one ascendancy (excluding unreleased placeholders such as
 * Marauder/Templar with `ascendancies = {}` in 1.0). Falls back to total parsed
 * class entries for minimal mock fixtures that omit `ascendancies` blocks.
 */
function inspectTreeLuaClassCounts(treeLuaText: string): TreeClassCountSnapshot {
  const specs = parseClassSpecsFromLua(treeLuaText);
  const playableClassIds = new Set<number>();
  for (const entry of specs) {
    if (entry.ascendancyName.length > 0) {
      playableClassIds.add(entry.classId);
    }
  }
  const rawCount = Object.keys(parseClassesFromTreeLua(treeLuaText)).length;
  if (playableClassIds.size > 0) {
    return { playableCount: playableClassIds.size, rawCount };
  }
  return { playableCount: rawCount, rawCount };
}

/**
 * Best-effort, read-only, daemon-free detection of the installed PoE2 engine patch from
 * `TreeData/<ver>` (including the 1.0 overlay when active, e.g. `0_5` -> `0.5`, `1_0` -> `1.0`)
 * or `manifest.xml`. Never materializes overlay cache files to disk.
 */
export function detectInstalledEnginePatch(
  engineDir?: string | undefined,
  options?: {
    readonly assetsDir?: string | undefined;
    readonly runtimeDir?: string | undefined;
    readonly cacheDir?: string | undefined;
    readonly execPath?: string | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  },
): string | null {
  return detectEnginePatchFromDir(engineDir, undefined, options);
}

/**
 * Detect PoB2 0.25.0 hybrid pre-unpack state where native `TreeData/1_0/tree.lua` is present
 * while `Data/Misc.lua` still holds 0.5.5 ailment duration constants (`BaseIgniteDuration = 4`,
 * `BasePoisonDuration = 2`, `BaseBleedingDuration = 5`). Single-constant drift fixtures
 * (e.g. only `BaseIgniteDuration = 4` without `BasePoisonDuration = 2`) stay `"1.0"` so drift
 * checks still catch regressions.
 */
function hasPreUnpack055MiscData(engineDir: string): boolean {
  try {
    const gameDir = resolveGameDir(engineDir);
    const miscPath = path.join(gameDir, "Data", "Misc.lua");
    const sig = statStamp(miscPath);
    const cached = PRE_UNPACK_MISC_CACHE.get(miscPath);
    if (cached !== undefined && cached.signature === sig) {
      return cached.value;
    }
    if (!fs.existsSync(miscPath) || !fs.statSync(miscPath).isFile()) {
      PRE_UNPACK_MISC_CACHE.set(miscPath, { signature: sig, value: false });
      return false;
    }
    const source = fs.readFileSync(miscPath, "utf8");
    const baseIgnite = extractLuaNumericConstant(source, "BaseIgniteDuration");
    const basePoison = extractLuaNumericConstant(source, "BasePoisonDuration");
    const baseBleed = extractLuaNumericConstant(source, "BaseBleedingDuration");
    const value = baseIgnite === 4 && basePoison === 2 && (baseBleed === null || baseBleed === 5);
    PRE_UNPACK_MISC_CACHE.set(miscPath, { signature: sig, value });
    return value;
  } catch {
    return false;
  }
}

/**
 * Package-internal read-only detection of the native engine data patch (`allowOverlay: false`),
 * ignoring the 1.0 passive-tree overlay and recognizing PoB2 0.25.0 hybrid trees (native `1_0`
 * tree paired with pre-unpack `0.5.5` `Data/Misc.lua`) so transitional 0.5.5 data cards stay aligned.
 */
export function detectNativeEngineDataPatch(
  engineDir?: string | undefined,
  options?: EngineTreeLookupOptions | undefined,
): string | null {
  const nativeTreePatch = detectEnginePatchFromDir(engineDir, false, options);
  if (
    nativeTreePatch !== null &&
    engineDir !== undefined &&
    (nativeTreePatch === "1.0" || nativeTreePatch.startsWith("1.")) &&
    hasPreUnpack055MiscData(engineDir)
  ) {
    return "0.5";
  }
  return nativeTreePatch;
}

/**
 * Shared 1.0 transition risk patch resolver for both `verifyGroundFactCards` and plain
 * `groundQuery` / `groundBatchQuery`.
 *
 * Explicit `--patch` / `activeEnginePatch` overrides always win. During the transitional
 * 0.5.5 engine + 1.0 passive-tree overlay window, tree-defined `keystone` cards evaluate
 * against the active tree patch (`activeEnginePatch`), while native engine/crafting/atlas
 * data cards evaluate against `nativeEngineDataPatch` (falling back to `activeEnginePatch`)
 * so plain `pob2 ground` and `pob2 ground --verify` report identical `[待复核]` status.
 */
export interface ResolveCardRiskPatchOptions {
  readonly card: Pick<FactCard, "category">;
  readonly activeEnginePatch?: string | null | undefined;
  readonly nativeEngineDataPatch?: string | null | undefined;
  readonly explicitEnginePatch?: string | null | undefined;
}

export function resolveCardRiskPatch(options: ResolveCardRiskPatchOptions): string | null {
  const explicit = normalizePatchArg(options.explicitEnginePatch);
  if (explicit !== null) {
    return explicit;
  }
  const active = normalizePatchArg(options.activeEnginePatch);
  const native = normalizePatchArg(options.nativeEngineDataPatch);
  if (options.card.category === "keystone") {
    return active ?? native;
  }
  return native ?? active;
}

function extractLuaNumericConstant(source: string, key: string): number | null {
  const escaped = escapeRegExp(key);
  const bracketRe = new RegExp(`\\[\\s*"${escaped}"\\s*\\]\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`);
  const bracketMatch = bracketRe.exec(source);
  if (bracketMatch?.[1] !== undefined) {
    const num = Number(bracketMatch[1]);
    if (Number.isFinite(num)) {
      return num;
    }
  }
  const identRe = new RegExp(`\\b${escaped}\\s*=\\s*(-?\\d+(?:\\.\\d+)?)`);
  const identMatch = identRe.exec(source);
  if (identMatch?.[1] !== undefined) {
    const num = Number(identMatch[1]);
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return null;
}

/**
 * Built-in filesystem probe runner that inspects installed PoB2 engine Lua files
 * (`Data/Misc.lua`, `Modules/Data.lua`, `Data/Gems.lua`, `TreeData/<ver>/tree.lua`, etc.)
 * to self-check `#38` `ground` fact cards deterministically.
 */
export function createEngineDirFactProbeRunner(
  engineDir?: string | undefined,
  options?: {
    readonly assetsDir?: string | undefined;
    readonly runtimeDir?: string | undefined;
    readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  },
): FactCardProbeRunner {
  const fileTextCache = new Map<string, string | null>();

  const readEngineFile = (relPath: string): string | null => {
    if (engineDir === undefined || engineDir.trim().length === 0) {
      return null;
    }
    const key = relPath.replaceAll("\\", "/");
    if (fileTextCache.has(key)) {
      return fileTextCache.get(key) ?? null;
    }
    try {
      const gameDir = resolveGameDir(engineDir);
      const fullPath = path.join(gameDir, ...key.split("/"));
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        fileTextCache.set(key, null);
        return null;
      }
      const txt = fs.readFileSync(fullPath, "utf8");
      fileTextCache.set(key, txt);
      return txt;
    } catch {
      fileTextCache.set(key, null);
      return null;
    }
  };

  let cachedClassCounts: TreeClassCountSnapshot | null | undefined;
  let cachedTreePatch: string | null | undefined;
  let cachedNativeDataPatch: string | null | undefined;

  const getTreePatch = (): string | null => {
    if (cachedTreePatch === undefined) {
      cachedTreePatch = detectEnginePatchFromDir(engineDir, undefined, options);
    }
    return cachedTreePatch;
  };

  const getNativeDataPatch = (): string | null => {
    if (cachedNativeDataPatch === undefined) {
      cachedNativeDataPatch = detectNativeEngineDataPatch(engineDir, options);
    }
    return cachedNativeDataPatch;
  };

  return (
    assertion: FactCardProbeAssertion,
    _card?: FactCard,
    activeEnginePatch?: string | null,
  ): FactCardProbeOutcome => {
    if (engineDir === undefined || engineDir.trim().length === 0) {
      return {
        assertionId: assertion.id,
        passed: false,
        skipped: true,
        actual: null,
        detail: "No local PoB2 engineDir available; probe skipped.",
      };
    }

    const explicitPatch = normalizePatchArg(activeEnginePatch);

    if (assertion.kind === "tree_classes") {
      if (cachedClassCounts === undefined) {
        const treeLoc = findTreeLua(engineDir, undefined, options);
        if (treeLoc === null || !fs.existsSync(treeLoc.filePath)) {
          cachedClassCounts = null;
        } else {
          cachedClassCounts = inspectTreeLuaClassCounts(fs.readFileSync(treeLoc.filePath, "utf8"));
        }
      }
      if (cachedClassCounts === null) {
        return {
          assertionId: assertion.id,
          passed: false,
          skipped: true,
          actual: null,
          detail: "TreeData/<ver>/tree.lua not found locally; probe skipped.",
        };
      }
      const outcome = evaluateFactCardAssertionValue(
        assertion,
        cachedClassCounts.playableCount,
        undefined,
        explicitPatch ?? getTreePatch(),
      );
      if (
        !outcome.passed &&
        cachedClassCounts.rawCount !== cachedClassCounts.playableCount &&
        outcome.detail !== undefined
      ) {
        return {
          ...outcome,
          detail: `${outcome.detail} (${cachedClassCounts.playableCount} playable / ${cachedClassCounts.rawCount} raw in tree.lua)`,
        };
      }
      return outcome;
    }

    let source = readEngineFile(assertion.target);
    let effectiveKey = assertion.key;
    if (source === null && assertion.fallbackTargets !== undefined) {
      for (const fallback of assertion.fallbackTargets) {
        const fallbackSource = readEngineFile(fallback.target);
        if (fallbackSource !== null) {
          source = fallbackSource;
          effectiveKey = fallback.key ?? assertion.key;
          break;
        }
      }
    }
    if (source === null) {
      return {
        assertionId: assertion.id,
        passed: false,
        skipped: true,
        actual: null,
        detail: `Engine file '${assertion.target}' not found locally; probe skipped.`,
      };
    }

    const dataEffectivePatch = explicitPatch ?? getNativeDataPatch();

    if (assertion.kind === "misc_constant") {
      const actual = extractLuaNumericConstant(source, effectiveKey);
      return evaluateFactCardAssertionValue(assertion, actual, undefined, dataEffectivePatch);
    }

    if (assertion.kind === "gems_field" || assertion.kind === "lua_pattern") {
      const exists = source.includes(effectiveKey);
      return evaluateFactCardAssertionValue(assertion, exists, undefined, dataEffectivePatch);
    }

    return {
      assertionId: assertion.id,
      passed: false,
      skipped: true,
      actual: null,
      detail: `Unsupported filesystem probe kind '${assertion.kind}'; pass a live daemon probeRunner.`,
    };
  };
}

/**
 * `#38` Self-checking `ground` fact card verifier.
 * Executes live engine/filesystem probe assertions for every card and auto-marks mismatched
 * or drifted cards as `needs_review` (`[待复核]`).
 */
export async function verifyGroundFactCards(
  probeRunner?: FactCardProbeRunner | undefined,
  options: VerifyGroundFactCardsOptions = {},
): Promise<GroundVerificationReport> {
  const store = options.store ?? getGameDataStore(options);
  const allCards = store.getFactCardIndex().cards;
  const slugFilter =
    options.slugs !== undefined && options.slugs.length > 0
      ? new Set(options.slugs.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0))
      : null;
  const catFilter =
    options.category !== undefined &&
    options.category !== null &&
    options.category.trim().length > 0
      ? options.category.trim().toLowerCase()
      : null;

  const selectedCards: FactCard[] = allCards.filter((card) => {
    if (slugFilter !== null && !slugFilter.has(card.slug.toLowerCase())) {
      return false;
    }
    if (catFilter !== null && card.category.toLowerCase() !== catFilter) {
      return false;
    }
    return true;
  });

  const effectiveEngineDir = options.engineDir ?? store.engineDir;
  const treeLookupOptions: EngineTreeLookupOptions = {
    assetsDir: options.assetsDir,
    runtimeDir: options.runtimeDir,
    cacheDir: options.cacheDir,
    execPath: options.execPath,
    env: options.env,
  };
  const explicitEnginePatch = normalizePatchArg(options.activeEnginePatch);
  const activeEnginePatch =
    explicitEnginePatch ??
    detectEnginePatchFromDir(effectiveEngineDir, undefined, treeLookupOptions);
  const nativeEngineDataPatch =
    explicitEnginePatch ?? detectNativeEngineDataPatch(effectiveEngineDir, treeLookupOptions);
  const runner =
    probeRunner ?? createEngineDirFactProbeRunner(effectiveEngineDir, treeLookupOptions);

  const entries: VerifiedFactCardEntry[] = [];
  let verifiedCount = 0;
  let needsReviewCount = 0;
  let unprobedCount = 0;

  for (const card of selectedCards) {
    const assertions = getFactCardProbeAssertions(card.slug);
    const cardRiskPatch = resolveCardRiskPatch({
      card,
      activeEnginePatch,
      nativeEngineDataPatch,
      explicitEnginePatch,
    });
    const risk10 = getGround10RiskMeta(card.slug, {
      patchVerified: card.patchVerified,
      activeEnginePatch: cardRiskPatch ?? undefined,
      hook: options.riskHook,
    });

    const outcomes: FactCardProbeOutcome[] = [];
    let passedCount = 0;
    let failedCount = 0;
    const reasons: string[] = [];

    for (const assertion of assertions) {
      const assertionPatch =
        explicitEnginePatch ??
        (assertion.kind === "tree_classes" ? activeEnginePatch : nativeEngineDataPatch);
      let outcome: FactCardProbeOutcome;
      try {
        outcome = await runner(assertion, card, assertionPatch);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        outcome = {
          assertionId: assertion.id,
          passed: false,
          actual: null,
          detail: `Probe error: ${msg}`,
        };
      }
      outcomes.push(outcome);
      if (outcome.skipped === true) {
        continue;
      }
      if (outcome.passed) {
        passedCount += 1;
      } else {
        failedCount += 1;
        reasons.push(
          outcome.detail ?? `Assertion '${assertion.id}' failed (${assertion.description}).`,
        );
      }
    }

    let status: FactCardSelfCheckStatus;
    let badge: VerifiedFactCardEntry["badge"];
    if (failedCount > 0) {
      status = "needs_review";
      badge = "[待复核]";
      needsReviewCount += 1;
    } else if (risk10?.status === "needs_review_1_0" && passedCount === 0) {
      status = "needs_review";
      badge = "[待复核]";
      reasons.push(
        `Active engine patch '${cardRiskPatch ?? "1.0"}' exceeds verified '${card.patchVerified}' (${risk10.risk} risk: ${risk10.driftReason}).`,
      );
      needsReviewCount += 1;
    } else if (passedCount > 0) {
      status = "verified";
      badge = "[已核验]";
      verifiedCount += 1;
    } else {
      status = "unprobed";
      badge = "[未探针]";
      unprobedCount += 1;
    }

    entries.push({
      slug: card.slug,
      title: card.title,
      patchVerified: card.patchVerified,
      status,
      badge,
      riskLevel: risk10?.risk ?? null,
      assertionsTotal: assertions.length,
      assertionsPassed: passedCount,
      assertionsFailed: failedCount,
      results: outcomes,
      reasons,
    });
  }

  return {
    ok: true,
    game: "poe2",
    activeEnginePatch,
    nativeEngineDataPatch,
    totalCards: entries.length,
    verifiedCount,
    needsReviewCount,
    unprobedCount,
    entries,
  };
}
