// SPDX-License-Identifier: GPL-3.0-only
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
export { isD2CoreUrl } from "./build_import/d2core/url.js";
export {
  formatFoxIdolUnsimulatedWarning,
  hasFoxIdolEnablerInRaw,
  partitionItemBondedLines,
} from "./build_import/fixups/fox_idol_bonded.js";
export { applyPostLoadFixups, type CleanBuildNotes } from "./build_import/fixups/post_load.js";
export {
  analyzeBuildXmlPostLoadWarnings,
  buildTreeDisconnectedWsContext,
  extractEquippedItemsFromXml,
  formatTreeDisconnectedWarning,
  parseBuildMetaFromXml,
  scanNonShamanBondedInXml,
  type TreeDisconnectedWarningContext,
} from "./build_import/fixups/scan.js";
export { importLocalPob2Build, scanLocalPob2Builds } from "./build_import/local_builds.js";
export { type ResolvedBuildSource, resolvePoe2BuildSource } from "./build_import/resolver.js";
export { fetchWeGameShare, parseWeGameShareUrl } from "./build_import/wegame/fetch.js";
export { extractXmlImportSummaryAndStats } from "./build_import/xml_summary.js";
export { decodeXmlEntities, escapeXmlText } from "./build_import/xml_text.js";
