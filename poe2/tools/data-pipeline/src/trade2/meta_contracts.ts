// SPDX-License-Identifier: GPL-3.0-only
import { type RealmMetadataBundle, TRADE2_REALMS, type Trade2Realm } from "../types.js";
import {
  EXTRA_IMPLICIT_KEEP_IDS,
  PSEUDO_KEEP_IDS,
  selectStatIdsFromIntl,
  TABLET_IMPLICIT_IDS,
  trimStats,
} from "./snapshot.js";

export const REQUIRED_STAT_GROUP_IDS = ["pseudo", "explicit", "implicit"] as const;
export const REQUIRED_ITEM_GROUP_IDS = ["map"] as const;
export const PENDING_REFRESH_STAT_IDS = [
  "pseudo.pseudo_number_of_unrevealed_mods",
  "implicit.stat_3663551379",
] as const;
export const REQUIRED_CORE_STAT_IDS: readonly string[] = [
  "pseudo.pseudo_number_of_uses_remaining",
  ...TABLET_IMPLICIT_IDS,
  "explicit.stat_1060572482",
];

const STAT_ID_RE = /^[a-z]+(?:\.[a-z0-9_]+)(?:\|[a-z0-9_]+)?$/i;
const CJK_RE = /[\u4e00-\u9fff]/;

export interface Trade2ContractOptions {
  readonly requirePendingRefreshIds?: boolean;
  readonly minCrossRealmCoverage?: number;
  readonly minLocalizedCjkRatio?: number;
}
export interface RealmContractStats {
  readonly uniqueStatCount: number;
  readonly totalStatEntries: number;
  readonly cjkRatio: number;
  readonly itemCount: number;
  readonly leagueCount: number;
}
export interface Trade2ContractReport {
  readonly ok: boolean;
  readonly violations: readonly string[];
  readonly pendingRefreshMissingIds: readonly string[];
  readonly realms: Readonly<Record<Trade2Realm, RealmContractStats>>;
  readonly crossRealmCoverage: Readonly<{ tw: number; cn: number }>;
}
export interface Trade2DegradationReport {
  readonly degraded: boolean;
  readonly reasons: readonly string[];
}

function validateRealm(
  bundle: RealmMetadataBundle,
  requiredIds: readonly string[],
  violations: string[],
): { readonly uniqueIds: ReadonlySet<string>; readonly stats: RealmContractStats } {
  const { realm, leagues, items, stats } = bundle;
  if (leagues.result.length === 0) violations.push(`${realm}: leagues list is empty`);
  const leagueIds = new Set<string>();
  for (const lg of leagues.result) {
    const id = lg.id.trim();
    if (id === "") violations.push(`${realm}: empty league id`);
    else if (leagueIds.has(id)) violations.push(`${realm}: duplicate league id '${id}'`);
    leagueIds.add(id);
  }
  const itemGroups = new Set<string>();
  let itemCount = 0;
  for (const g of items.result) {
    if (g.id.trim() === "") violations.push(`${realm}: empty item group id`);
    if (itemGroups.has(g.id)) violations.push(`${realm}: duplicate item group '${g.id}'`);
    itemGroups.add(g.id);
    const seen = new Set<string>();
    for (const e of g.entries) {
      itemCount += 1;
      if (e.type.trim() === "") violations.push(`${realm}/${g.id}: empty item type`);
      const k = `${e.type}\0${e.name ?? ""}\0${e.flags?.unique === true ? "u" : "n"}`;
      if (seen.has(k)) violations.push(`${realm}/${g.id}: duplicate item '${e.type}'`);
      seen.add(k);
    }
  }
  for (const rg of REQUIRED_ITEM_GROUP_IDS)
    if (!itemGroups.has(rg)) violations.push(`${realm}: missing item group '${rg}'`);
  if (itemCount === 0) violations.push(`${realm}: items list is empty`);

  const statGroups = new Set<string>();
  const uniqueIds = new Set<string>();
  let totalStatEntries = 0;
  let cjkEntries = 0;
  for (const g of stats.result) {
    if (g.id.trim() === "") violations.push(`${realm}: empty stat group id`);
    if (statGroups.has(g.id)) violations.push(`${realm}: duplicate stat group '${g.id}'`);
    statGroups.add(g.id);
    const strictId = g.id === "pseudo";
    const seenIds = new Set<string>();
    const seenTuples = new Set<string>();
    for (const e of g.entries) {
      totalStatEntries += 1;
      const [id, text] = [e.id.trim(), e.text.trim()];
      if (id === "" || !STAT_ID_RE.test(id)) violations.push(`${realm}/${g.id}: bad id '${e.id}'`);
      if (text === "") violations.push(`${realm}/${g.id}: empty text for '${e.id}'`);
      if (e.type.trim() === "") violations.push(`${realm}/${g.id}: empty type for '${e.id}'`);
      if (strictId && seenIds.has(id)) violations.push(`${realm}/${g.id}: dup stat id '${id}'`);
      seenIds.add(id);
      const tuple = `${id}\0${text}`;
      if (seenTuples.has(tuple)) violations.push(`${realm}/${g.id}: dup (id, text) '${id}'`);
      seenTuples.add(tuple);
      uniqueIds.add(id);
      if (CJK_RE.test(text)) cjkEntries += 1;
    }
  }
  for (const rg of REQUIRED_STAT_GROUP_IDS)
    if (!statGroups.has(rg)) violations.push(`${realm}: missing stat group '${rg}'`);
  for (const rid of requiredIds)
    if (!uniqueIds.has(rid)) violations.push(`${realm}: missing required stat '${rid}'`);
  const cjkRatio = totalStatEntries > 0 ? cjkEntries / totalStatEntries : 0;
  const rs: RealmContractStats = {
    uniqueStatCount: uniqueIds.size,
    totalStatEntries,
    cjkRatio,
    itemCount,
    leagueCount: leagues.result.length,
  };
  return { uniqueIds, stats: rs };
}

export function validateSnapshotKeepIdsContract(): readonly string[] {
  const violations: string[] = [];
  if (!PSEUDO_KEEP_IDS.has("pseudo.pseudo_number_of_uses_remaining"))
    violations.push("PSEUDO_KEEP_IDS missing pseudo.pseudo_number_of_uses_remaining");
  if (!PSEUDO_KEEP_IDS.has("pseudo.pseudo_number_of_unrevealed_mods"))
    violations.push("PSEUDO_KEEP_IDS missing pseudo.pseudo_number_of_unrevealed_mods");
  if (!EXTRA_IMPLICIT_KEEP_IDS.has("implicit.stat_3663551379"))
    violations.push("EXTRA_IMPLICIT_KEEP_IDS missing implicit.stat_3663551379");

  const probe = {
    result: [
      {
        id: "pseudo",
        label: "Pseudo",
        entries: [{ id: PENDING_REFRESH_STAT_IDS[0], text: "# Unrevealed Mods", type: "pseudo" }],
      },
      {
        id: "implicit",
        label: "Implicit",
        entries: [{ id: PENDING_REFRESH_STAT_IDS[1], text: "Trarthan Cannon", type: "implicit" }],
      },
    ],
  };
  const trimmed = trimStats(probe, selectStatIdsFromIntl(probe).keepIds);
  const kept = new Set(trimmed.result.flatMap((g) => g.entries.map((e) => e.id)));
  for (const id of PENDING_REFRESH_STAT_IDS)
    if (!kept.has(id)) violations.push(`selectStatIdsFromIntl/trimStats dropped '${id}'`);
  return violations;
}

export function validateTrade2MetaContracts(
  bundles: Readonly<Record<Trade2Realm, RealmMetadataBundle>>,
  opts?: Trade2ContractOptions,
): Trade2ContractReport {
  const requirePending = opts?.requirePendingRefreshIds ?? true;
  const minCov = opts?.minCrossRealmCoverage ?? 0.85;
  const minCjk = opts?.minLocalizedCjkRatio ?? 0.8;
  const violations: string[] = [];
  const reqIds = requirePending
    ? [...REQUIRED_CORE_STAT_IDS, ...PENDING_REFRESH_STAT_IDS]
    : REQUIRED_CORE_STAT_IDS;
  const [idxIntl, idxTw, idxCn] = [
    validateRealm(bundles.intl, reqIds, violations),
    validateRealm(bundles.tw, reqIds, violations),
    validateRealm(bundles.cn, reqIds, violations),
  ];
  const pendingRefreshMissingIds = PENDING_REFRESH_STAT_IDS.filter(
    (id) => !idxIntl.uniqueIds.has(id) || !idxTw.uniqueIds.has(id) || !idxCn.uniqueIds.has(id),
  );
  const cov = (target: ReadonlySet<string>): number => {
    if (idxIntl.uniqueIds.size === 0) return 0;
    let shared = 0;
    for (const id of idxIntl.uniqueIds) if (target.has(id)) shared += 1;
    return shared / idxIntl.uniqueIds.size;
  };
  const [tw, cn] = [cov(idxTw.uniqueIds), cov(idxCn.uniqueIds)];
  if (tw < minCov) violations.push(`tw coverage ${tw.toFixed(3)} < ${minCov}`);
  if (cn < minCov) violations.push(`cn coverage ${cn.toFixed(3)} < ${minCov}`);
  if (idxIntl.stats.cjkRatio > 0.05) violations.push(`intl CJK ratio > 0.05`);
  if (idxTw.stats.cjkRatio < minCjk) violations.push(`tw CJK ratio < ${minCjk}`);
  if (idxCn.stats.cjkRatio < minCjk) violations.push(`cn CJK ratio < ${minCjk}`);
  return {
    ok: violations.length === 0,
    violations,
    pendingRefreshMissingIds,
    realms: { intl: idxIntl.stats, tw: idxTw.stats, cn: idxCn.stats },
    crossRealmCoverage: { tw, cn },
  };
}

export function detectTrade2MetaDegradation(
  baseline: Readonly<Record<Trade2Realm, RealmMetadataBundle>>,
  candidate: Readonly<Record<Trade2Realm, RealmMetadataBundle>>,
  opts?: { readonly maxStatDropRatio?: number; readonly maxCjkDrop?: number },
): Trade2DegradationReport {
  const [maxDrop, maxCjkDrop] = [opts?.maxStatDropRatio ?? 0.05, opts?.maxCjkDrop ?? 0.1];
  const baseRep = validateTrade2MetaContracts(baseline, { requirePendingRefreshIds: false });
  const candRep = validateTrade2MetaContracts(candidate, { requirePendingRefreshIds: false });
  const reasons: string[] = [];
  for (const r of TRADE2_REALMS) {
    const [b, c] = [baseRep.realms[r], candRep.realms[r]];
    if (b.uniqueStatCount > 0 && c.uniqueStatCount < b.uniqueStatCount * (1 - maxDrop))
      reasons.push(`${r}: stat count dropped ${b.uniqueStatCount} -> ${c.uniqueStatCount}`);
    if (c.itemCount < b.itemCount)
      reasons.push(`${r}: item count dropped ${b.itemCount} -> ${c.itemCount}`);
    if (r !== "intl" && b.cjkRatio - c.cjkRatio > maxCjkDrop)
      reasons.push(`${r}: CJK ratio dropped ${b.cjkRatio.toFixed(3)} -> ${c.cjkRatio.toFixed(3)}`);
    const bIds = new Set(baseline[r].stats.result.flatMap((g) => g.entries.map((e) => e.id)));
    const cIds = new Set(candidate[r].stats.result.flatMap((g) => g.entries.map((e) => e.id)));
    for (const id of [...REQUIRED_CORE_STAT_IDS, ...PENDING_REFRESH_STAT_IDS])
      if (bIds.has(id) && !cIds.has(id)) reasons.push(`${r}: dropped protected stat '${id}'`);
  }
  return { degraded: reasons.length > 0, reasons };
}
