// SPDX-License-Identifier: GPL-3.0-only
export {
  checkPublicHttpsUrl,
  createPinnedLookup,
  fetchPublicHttps,
  isPrivateOrBlockedIp,
  isPublicIpAddress,
  type PinnedDnsAddress,
} from "@pob4agents/platform";
export {
  classifyImportInput,
  decodeBuildPayloadPure,
  extractActiveSpecNodeIds,
  isWeGameShareUrl,
} from "./classify.js";
export { resolveD2CoreAppAccessKey } from "./d2core/client.js";
export { fetchD2CoreNotes } from "./d2core/notes.js";
export { isD2CoreUrl } from "./d2core/url.js";
export {
  formatFoxIdolUnsimulatedWarning,
  hasFoxIdolEnablerInRaw,
  partitionItemBondedLines,
} from "./fixups/fox_idol_bonded.js";
export {
  applyPostLoadFixups,
  type CleanBuildNotes,
  detectWorkerResOverrideLines,
} from "./fixups/post_load.js";
export {
  type EquippedItemRawTuple,
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
  stripBondedLinesFromItemRaw,
} from "./fixups/res_override.js";
export {
  analyzeBuildXmlPostLoadWarnings,
  buildTreeDisconnectedWsContext,
  extractEquippedItemsFromXml,
  formatTreeDisconnectedWarning,
  parseBuildMetaFromXml,
  scanNonShamanBondedInXml,
  type TreeDisconnectedWarningContext,
} from "./fixups/scan.js";
export { importLocalPob2Build, scanLocalPob2Builds } from "./local_builds.js";
export { type ResolvedBuildSource, resolvePoe2BuildSource } from "./resolver.js";
export { convertWeGameBundleToPob2Xml } from "./wegame/convert.js";
export { fetchWeGameShare, parseWeGameShareUrl } from "./wegame/fetch.js";

export { sanitizeWeGameResponses } from "./wegame/sanitize.js";

export { HAS_CJK_RE, WeGameTranslator } from "./wegame/translate.js";
export { extractXmlImportSummaryAndStats } from "./xml_summary.js";
export { decodeXmlEntities, escapeXmlText } from "./xml_text.js";
