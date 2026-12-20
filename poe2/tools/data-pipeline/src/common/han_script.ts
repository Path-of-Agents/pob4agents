// SPDX-License-Identifier: GPL-3.0-only
import {
  buildHanScriptSets as buildCoreHanScriptSets,
  findStrictSimplifiedChars,
  findStrictTraditionalChars,
  type HanScriptSets,
  hasStrictSimplifiedHan,
  hasStrictTraditionalHan,
} from "@pob4agents/core";
import { loadDefaultHanFoldMap } from "./pobtools_zh.js";

export type { HanScriptSets };
export {
  findStrictSimplifiedChars,
  findStrictTraditionalChars,
  hasStrictSimplifiedHan,
  hasStrictTraditionalHan,
};

/**
 * Derives disjoint strictly-Traditional and strictly-Simplified Han character sets from a
 * `han_fold.json` map (defaulting to the repo SSOT file), delegating to L0 `@pob4agents/core`.
 */
export function buildHanScriptSets(
  hanFoldMap: ReadonlyMap<string, string> = loadDefaultHanFoldMap(),
): HanScriptSets {
  return buildCoreHanScriptSets(hanFoldMap);
}
