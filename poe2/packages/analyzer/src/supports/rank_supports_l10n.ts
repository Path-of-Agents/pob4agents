// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import { resolvePoe2ClassLocale } from "@pob4agents/game-data";
import type { Trade2Realm } from "@pob4agents/schema";

export interface ResolvedSupportRowL10n {
  readonly nameZh?: string | undefined;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly localizedName: string;
}

/**
 * Determine the effective Chinese locale (`"cn"` | `"tw"` | `null`) of a `rank_supports` Lua RPC
 * reply, trusting Lua's reported `lang` first (even when `"en"`) and falling back to the worker's
 * locale only when Lua omitted `lang`.
 */
export function resolveEffectiveSupportLocale(
  luaRes: Readonly<Record<string, unknown>>,
  workerLocale: string | undefined,
): "cn" | "tw" | null {
  const luaLang = readStringOr(luaRes, "lang").trim();
  return luaLang.length > 0
    ? resolvePoe2ClassLocale(luaLang)
    : resolvePoe2ClassLocale(workerLocale);
}

/**
 * Reconcile offline catalog localization (`meta`) with runtime Lua `support_rank_kernel.lua`
 * `nameZh` passthrough without mutating canonical English `name` / `gemId` / `skillId`.
 *
 * Strictly uses Lua's actual `effectiveLocale` (`"cn"` | `"tw"` | `null`) to decide whether
 * `row.nameZh` belongs in `zhCn` vs `zhTw`; when `effectiveLocale === null`, never guesses by
 * `realm` so CN/TW names can never cross-contaminate.
 */
export function resolveSupportRowLocalization(
  row: Readonly<Record<string, unknown>>,
  resolvedName: string,
  meta:
    | Readonly<{
        readonly zhCn: string;
        readonly zhTw: string;
        readonly localizedName: string;
      }>
    | undefined,
  effectiveLocale: "cn" | "tw" | null,
  realm: Trade2Realm | undefined,
): ResolvedSupportRowL10n {
  const rowNameZh = readStringOr(row, "nameZh").trim();
  const validRowZh = rowNameZh.length > 0 && rowNameZh !== resolvedName ? rowNameZh : undefined;
  const metaCn = meta?.zhCn.trim() ?? "";
  const metaTw = meta?.zhTw.trim() ?? "";
  const metaLoc = meta?.localizedName.trim() ?? "";

  const zhCn = metaCn.length > 0 ? metaCn : effectiveLocale === "cn" ? (validRowZh ?? "") : "";
  const zhTw = metaTw.length > 0 ? metaTw : effectiveLocale === "tw" ? (validRowZh ?? "") : "";

  let localizedName: string;
  if (realm === "cn") {
    localizedName = zhCn || metaLoc || resolvedName;
  } else if (realm === "tw") {
    localizedName = zhTw || metaLoc || resolvedName;
  } else if (realm === "intl") {
    localizedName = metaLoc || resolvedName;
  } else if (metaLoc.length > 0 && metaLoc !== resolvedName) {
    localizedName = metaLoc;
  } else if (effectiveLocale === "cn") {
    localizedName = zhCn || metaLoc || resolvedName;
  } else if (effectiveLocale === "tw") {
    localizedName = zhTw || metaLoc || resolvedName;
  } else {
    localizedName = metaLoc || resolvedName;
  }

  return {
    ...(validRowZh !== undefined ? { nameZh: validRowZh } : {}),
    zhCn,
    zhTw,
    localizedName,
  };
}
