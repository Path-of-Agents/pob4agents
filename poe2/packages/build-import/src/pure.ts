// SPDX-License-Identifier: GPL-3.0-only
/**
 * Pure Isomorphic entrypoint (`@pob4agents/build-import/pure`).
 * STRICT INVARIANT: ZERO `node:*` imports and ZERO Node globals across this file and its entire
 * transitive import graph (safe for Web / Browser / Extension reuse).
 */

export {
  type EquippedItemRawTuple,
  type ResOverrideScanResult,
  scanResOverrideLinesInItems,
} from "./build_import/fixups/res_override.js";
export {
  matchQuestRewardsFromStats,
  type QuestRewardSpecInput,
} from "./build_import/wegame/quest_config.js";
export { decodeXmlEntities, readXmlAttr } from "./build_import/xml_text.js";
