// SPDX-License-Identifier: GPL-3.0-only
import { readStringOr } from "@pob4agents/core";
import type { Trade2Realm } from "@pob4agents/schema";

export interface ResolvedSupportRowL10n {
  readonly nameZh?: string | undefined;
  readonly zhCn: string;
  readonly zhTw: string;
  readonly localizedName: string;
}

/**
 * Reconcile offline catalog localization (`meta`) with runtime Lua `support_rank_kernel.lua`
 * `nameZh` passthrough without mutating canonical English `name` / `gemId` / `skillId`.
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
  workerLocale: "cn" | "tw" | null,
  realm: Trade2Realm | undefined,
): ResolvedSupportRowL10n {
  const rowNameZh = readStringOr(row, "nameZh").trim();
  const validRowZh = rowNameZh.length > 0 && rowNameZh !== resolvedName ? rowNameZh : undefined;
  const metaCn = meta?.zhCn.trim() ?? "";
  const metaTw = meta?.zhTw.trim() ?? "";
  const metaLoc = meta?.localizedName.trim() ?? "";

  const zhCn =
    metaCn.length > 0
      ? metaCn
      : workerLocale === "cn" || (workerLocale === null && realm === "cn")
        ? (validRowZh ?? "")
        : "";
  const zhTw =
    metaTw.length > 0
      ? metaTw
      : workerLocale === "tw" || (workerLocale === null && realm === "tw")
        ? (validRowZh ?? "")
        : "";

  let localizedName: string;
  if (realm === "cn") {
    localizedName = zhCn || metaLoc || resolvedName;
  } else if (realm === "tw") {
    localizedName = zhTw || metaLoc || resolvedName;
  } else if (realm === "intl") {
    localizedName = metaLoc || resolvedName;
  } else {
    localizedName =
      metaLoc.length > 0 && metaLoc !== resolvedName
        ? metaLoc
        : (validRowZh ?? (metaLoc.length > 0 ? metaLoc : resolvedName));
  }

  return {
    ...(validRowZh !== undefined ? { nameZh: validRowZh } : {}),
    zhCn,
    zhTw,
    localizedName,
  };
}
