// SPDX-License-Identifier: GPL-3.0-only
import type { GameDataStore } from "@pob4agents/game-store";

export type BuildPlannerLang = "en" | "zh-CN" | "zh-TW";

/**
 * PoE2 1.0 in-game Build Planner weapon set index:
 * `0` (or omitted) = shared tree, `1..3` = Weapon Set 1..3.
 */
export type BuildPlannerWeaponSet = 0 | 1 | 2 | 3;

export type BuildPlannerLevelInterval = number | readonly [number, number];

export interface BuildPlannerPassiveObject {
  readonly id: string;
  readonly level_interval?: BuildPlannerLevelInterval | undefined;
  readonly weapon_set?: BuildPlannerWeaponSet | undefined;
  readonly additional_text?: string | undefined;
}

export type BuildPlannerPassiveEntry = string | BuildPlannerPassiveObject;

export interface BuildPlannerSupportObject {
  readonly id: string;
  readonly level_interval?: BuildPlannerLevelInterval | undefined;
  readonly additional_text?: string | undefined;
}

export type BuildPlannerSupportEntry = string | BuildPlannerSupportObject;

export interface BuildPlannerSkillObject {
  readonly id: string;
  readonly level_interval?: BuildPlannerLevelInterval | undefined;
  readonly additional_text?: string | undefined;
  readonly support_skills?: readonly BuildPlannerSupportEntry[] | undefined;
}

export interface BuildPlannerInventorySlot {
  readonly inventory_id: string;
  readonly slot_x?: number | undefined;
  readonly slot_y?: number | undefined;
  readonly level_interval?: BuildPlannerLevelInterval | undefined;
  readonly unique_name?: string | undefined;
  readonly additional_text?: string | undefined;
}

export interface BuildPlannerDocument {
  readonly name: string;
  readonly author?: string | undefined;
  readonly link?: string | undefined;
  readonly description?: string | undefined;
  readonly ascendancy?: string | undefined;
  readonly passives?: readonly BuildPlannerPassiveEntry[] | undefined;
  readonly skills?: readonly BuildPlannerSkillObject[] | undefined;
  readonly inventory_slots?: readonly BuildPlannerInventorySlot[] | undefined;
}

export interface BuildPlannerStageSummary {
  readonly index: number;
  readonly title: string;
  readonly levelInterval: readonly [number, number];
  readonly passiveCount: number;
}

export interface BuildPlannerParallelVariant {
  readonly index: number;
  readonly title: string;
  readonly passiveCount: number;
  readonly isActive: boolean;
}

export interface ExportPoe2BuildStats {
  readonly stageCount: number;
  readonly passiveCount: number;
  readonly weaponSet1Nodes: number;
  readonly weaponSet2Nodes: number;
  readonly weaponSet3Nodes: number;
  readonly skillCount: number;
  readonly supportCount: number;
  readonly inventorySlotCount: number;
  readonly flaskAndCharmSlotCount: number;
  readonly uniqueNamesEmitted: number;
  readonly uniqueNamesOmittedForLocale: number;
  readonly treeNodeIndexSize: number;
  readonly stages?: readonly BuildPlannerStageSummary[] | undefined;
  readonly parallelVariants?: readonly BuildPlannerParallelVariant[] | undefined;
}

export interface ExportPoe2BuildOptions {
  /** Target display/client locale (`zh-CN`/`zh-TW` omit `unique_name` by default; `en` includes it). */
  readonly lang?: string | null | undefined;
  /** Explicit override for `unique_name` emission (defaults to `lang === "en"`). */
  readonly includeUniqueName?: boolean | undefined;
  /** Merge all `<Spec>` stages in `<Tree>` into a single `.build` with `level_interval` spans. */
  readonly mergeStages?: boolean | undefined;
  /** Optional explicit build display name override. */
  readonly name?: string | undefined;
  /** Optional explicit author metadata. */
  readonly author?: string | undefined;
  /** Optional explicit link metadata. */
  readonly link?: string | undefined;
  /** Optional assets directory override for locating `assets/data/tree_1_0.lua.gz`. */
  readonly assetsDir?: string | undefined;
  /** Optional preloaded `tree_1_0.lua` text (primarily for isolated tests). */
  readonly treeLuaText?: string | undefined;
  /** Optional `GameDataStore` override for gem/l10n catalog lookup. */
  readonly store?: GameDataStore | undefined;
  /** Injectable environment mapping (defaults to `process.env`). */
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
}

export interface ExportPoe2BuildResult {
  readonly build: BuildPlannerDocument;
  readonly json: string;
  readonly filename: string;
  readonly lang: BuildPlannerLang;
  readonly mergeStages: boolean;
  readonly stats: ExportPoe2BuildStats;
  readonly warnings: readonly string[];
}

export interface KnownFolderExecResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly errorCode?: string | undefined;
}

export type KnownFolderExecRunner = (
  command: string,
  args: readonly string[],
) => KnownFolderExecResult;

export interface ResolveGameBuildsDirOptions {
  readonly platform?: NodeJS.Platform | undefined;
  readonly env?: Readonly<NodeJS.ProcessEnv> | undefined;
  readonly homeDir?: string | undefined;
  /** Low-level injectable runner for the Windows PowerShell `SHGetKnownFolderPath` invocation. */
  readonly knownFolderRunner?: KnownFolderExecRunner | undefined;
  /** High-level injectable seam for resolving Windows `FOLDERID_Documents`. */
  readonly resolveWindowsDocumentsDir?: (() => string | null) | undefined;
  /** Optional filesystem existence check override for cross-platform tests. */
  readonly existsSync?: ((targetPath: string) => boolean) | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface ResolvedGameBuildsDir {
  readonly dir: string;
  readonly method:
    | "win32_known_folder_seam"
    | "win32_shgetknownfolderpath"
    | "win32_onedrive_env_fallback"
    | "win32_userprofile_fallback"
    | "linux_steam_proton"
    | "darwin_app_support"
    | "darwin_documents";
  readonly warnings: readonly string[];
}

export interface WriteGameBuildDirOptions extends ResolveGameBuildsDirOptions {
  /** Optional explicit target filename (sanitized before writing; defaults to `result.filename`). */
  readonly filename?: string | undefined;
}

export interface WriteGameBuildDirResult {
  readonly dir: string;
  readonly filePath: string;
  readonly filename: string;
  readonly method: ResolvedGameBuildsDir["method"];
  readonly bytesWritten: number;
  readonly warnings: readonly string[];
}
