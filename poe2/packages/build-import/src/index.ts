// SPDX-License-Identifier: GPL-3.0-only
export {
  exportPob2CodeToBuildPlanner,
  exportPob2XmlToBuildPlanner,
} from "./build_export/build_planner.js";
export {
  buildWindowsKnownFolderPowershellCommand,
  resolvePoe2GameBuildsDir,
  sanitizeBuildPlannerFilename,
  WINDOWS_FOLDERID_DOCUMENTS_GUID,
  writeBuildPlannerFileToGameDir,
} from "./build_export/build_planner_gamedir.js";
export { assertValidInventorySlot } from "./build_export/build_planner_items.js";
export {
  assertValidWeaponSet,
  type BundledTree10Index,
  loadBundledTree10Index,
  parseBundledTree10IndexFromLua,
  type TreeAscendancyEntry,
  type TreeNodeExportMeta,
} from "./build_export/build_planner_tree.js";
export type {
  BuildPlannerDocument,
  BuildPlannerInventorySlot,
  BuildPlannerLang,
  BuildPlannerLevelInterval,
  BuildPlannerPassiveEntry,
  BuildPlannerPassiveObject,
  BuildPlannerSkillObject,
  BuildPlannerStageSummary,
  BuildPlannerSupportEntry,
  BuildPlannerSupportObject,
  BuildPlannerWeaponSet,
  ExportPoe2BuildOptions,
  ExportPoe2BuildResult,
  ExportPoe2BuildStats,
  KnownFolderExecResult,
  KnownFolderExecRunner,
  ResolvedGameBuildsDir,
  ResolveGameBuildsDirOptions,
  WriteGameBuildDirOptions,
  WriteGameBuildDirResult,
} from "./build_export/build_planner_types.js";
export {
  type BuildShareProvider,
  type Poe2DbPageLang,
  type Poe2DbShareResult,
  shareBuildToPoe2Db,
} from "./build_export/poe2db_share.js";
export {
  classifyImportInput,
  extractActiveSpecNodeIds,
  isWeGameShareUrl,
} from "./build_import/classify.js";
export { resolveD2CoreAppAccessKey } from "./build_import/d2core/client.js";
export { fetchD2CoreNotes } from "./build_import/d2core/notes.js";
export {
  classifyD2CoreUrl,
  createD2CoreUnsupportedUrlError,
  isD2CoreUrl,
} from "./build_import/d2core/url.js";
export {
  formatFoxIdolUnsimulatedWarning,
  hasFoxIdolEnablerInRaw,
  partitionItemBondedLines,
} from "./build_import/fixups/fox_idol_bonded.js";
export { applyPostLoadFixups, type CleanBuildNotes } from "./build_import/fixups/post_load.js";
export {
  buildTreeDisconnectedWsContext,
  extractEquippedItemsFromXml,
  formatTreeDisconnectedWarning,
  type TreeDisconnectedWarningContext,
} from "./build_import/fixups/scan.js";
export { importLocalPob2Build, scanLocalPob2Builds } from "./build_import/local_builds.js";
export { type ResolvedBuildSource, resolvePoe2BuildSource } from "./build_import/resolver.js";
export { parseWeGameShareUrl } from "./build_import/wegame/fetch.js";
export { extractXmlImportSummaryAndStats } from "./build_import/xml_summary.js";
export { decodeXmlEntities, escapeXmlText } from "./build_import/xml_text.js";
