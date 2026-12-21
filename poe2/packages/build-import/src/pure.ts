// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure Isomorphic entrypoint (`@pob4agents/build-import/pure`).
 * STRICT INVARIANT: ZERO `node:*` imports and ZERO Node globals across this file and its entire
 * transitive import graph (safe for Web / Browser / Extension reuse).
 */

export {
  classifyImportInput,
  decodeBuildPayloadPure,
  extractActiveSpecNodeIds,
  parseShareUrl,
} from "./build_import/classify.js";
export {
  type EquippedItemRawTuple,
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
  stripBondedLinesFromItemRaw,
} from "./build_import/fixups/res_override.js";
export { convertWeGameBundleToPob2Xml } from "./build_import/wegame/convert.js";
export { extractWeGameItemMods, renderWeGameItemText } from "./build_import/wegame/item_render.js";
export {
  matchQuestRewardsFromStats,
  type QuestRewardSpecInput,
} from "./build_import/wegame/quest_config.js";
export { sanitizeWeGameResponses } from "./build_import/wegame/sanitize.js";
export { BUNDLED_COMMON_UNIQUES, CATALYST_ZH_TO_EN } from "./build_import/wegame/tables.js";
export {
  cleanWeGameText,
  HAS_CJK_RE,
  splitLeadingModTags,
  WeGameStatTemplateIndex,
  WeGameTranslator,
} from "./build_import/wegame/translate.js";
export { decodeXmlEntities, readXmlAttr } from "./build_import/xml_text.js";
