// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readOptionalString, readStringOr } from "@pob4agents/core";
import { resolveLocalizedPoe2ClassName, resolvePoe2ClassLocale } from "@pob4agents/game-data";

import {
  CORE_STAT_KEYS,
  callBatchOrSequential,
  cleanPointsRecord,
  DEFENCE_SUMMARY_KEYS,
  extractPointsUsed,
  formatStatDelta,
  formatStatNumber,
  jsonSafeStat,
  NIGHTGUARD_STAT_KEYS,
  OFFENCE_SUMMARY_KEYS,
  parseNumericOrNull,
  safeMinEleMaxHit,
  statFloat,
  stripPobEscapes,
} from "./helpers.js";
import type {
  BuildDigest,
  DigestDiff,
  HeadlineDigest,
  SnapshotWorker,
  StatDeltaRow,
} from "./types.js";

export function digestFromStats(
  stats: Readonly<Record<string, unknown>>,
  options: {
    readonly warnings?: readonly string[] | undefined;
    readonly buildInfo?: Readonly<Record<string, unknown>> | undefined;
    readonly buildHeader?: Readonly<Record<string, unknown>> | undefined;
    readonly skillFlags?: Readonly<Record<string, unknown>> | undefined;
  } = {},
): BuildDigest {
  let primaryDpsKey = "CombinedDPS";
  const fullDps = statFloat(stats.FullDPS);
  const combDps = statFloat(stats.CombinedDPS);
  const minionDps = statFloat(stats.MinionCombinedDPS);
  if (fullDps > 0) {
    primaryDpsKey = "FullDPS";
  } else if (minionDps > combDps) {
    primaryDpsKey = "MinionCombinedDPS";
  }

  const buildInfo = options.buildInfo ? { ...options.buildInfo } : {};
  const buildHeader = options.buildHeader ? { ...options.buildHeader } : {};
  const ptsUsed = extractPointsUsed(buildInfo, stats);

  return {
    game: "poe2",
    stats: { ...stats },
    warnings: [...(options.warnings ?? [])],
    buildInfo,
    buildHeader,
    primaryDpsKey,
    primaryDps: jsonSafeStat(stats[primaryDpsKey]),
    totalEhp: jsonSafeStat(stats.TotalEHP),
    life: jsonSafeStat(stats.Life),
    spirit: jsonSafeStat(stats.Spirit),
    ...(ptsUsed !== null ? { pointsUsed: ptsUsed } : {}),
    ...(options.skillFlags !== undefined ? { skillFlags: { ...options.skillFlags } } : {}),
  };
}

export function headlineFromDigest(digest: BuildDigest): HeadlineDigest {
  const stats = digest.stats;
  return {
    primaryDpsKey: digest.primaryDpsKey,
    primaryDps: digest.primaryDps,
    totalEhp: digest.totalEhp,
    life: digest.life,
    mana: jsonSafeStat(stats.Mana),
    spirit: digest.spirit,
    spiritUnreserved: jsonSafeStat(stats.SpiritUnreserved),
    offence: {
      averageDamage: jsonSafeStat(stats.AverageDamage),
      speed: jsonSafeStat(stats.Speed),
      manaCost: jsonSafeStat(stats.ManaCost),
    },
    points: cleanPointsRecord(digest.buildInfo.points),
  };
}

function applyLocalizedClassFallback(
  info: Record<string, unknown>,
  locale: "cn" | "tw" | null,
): void {
  if (locale === null) {
    return;
  }
  const clsZh = resolveLocalizedPoe2ClassName(
    readStringOr(info, "className"),
    readOptionalString(info, "classNameZh"),
    locale,
  );
  if (clsZh !== undefined) {
    info.classNameZh = clsZh;
  }
  const ascZh = resolveLocalizedPoe2ClassName(
    readStringOr(info, "ascendClassName"),
    readOptionalString(info, "ascendClassNameZh"),
    locale,
  );
  if (ascZh !== undefined) {
    info.ascendClassNameZh = ascZh;
  }
}

export async function captureDigest(worker: SnapshotWorker): Promise<BuildDigest> {
  const responses = await callBatchOrSequential(worker, [
    { method: "get_stats", params: {} },
    { method: "get_sidebar", params: {} },
    { method: "get_build_info", params: {} },
    { method: "get_build_header", params: {} },
  ]);

  const statsRes = responses[0] ?? {};
  const sidebarRes = responses[1] ?? {};
  const infoRes = responses[2] ?? {};
  const headerRes = responses[3] ?? {};

  const stats = isRecord(statsRes.stats) ? statsRes.stats : {};
  const info: Record<string, unknown> = { ...infoRes };
  if (info.points === undefined && isRecord(statsRes.points)) {
    info.points = cleanPointsRecord(statsRes.points);
  } else if (isRecord(info.points)) {
    info.points = cleanPointsRecord(info.points);
  }
  applyLocalizedClassFallback(info, resolvePoe2ClassLocale(worker.getLocale?.()));

  const rawWarnings = Array.isArray(sidebarRes.warnings) ? sidebarRes.warnings : [];
  const warnings: string[] = [];
  for (const w of rawWarnings) {
    if (typeof w === "string") {
      const cleaned = stripPobEscapes(w);
      if (cleaned.length > 0) {
        warnings.push(cleaned);
      }
    } else if (isRecord(w)) {
      const cleaned = stripPobEscapes(w.raw ?? w.text ?? "");
      if (cleaned.length > 0) {
        warnings.push(cleaned);
      }
    }
  }

  return digestFromStats(stats, {
    warnings,
    buildInfo: info,
    buildHeader: headerRes,
  });
}

export function compactDigestSummary(
  digest: BuildDigest,
  lang?: string | undefined,
): Record<string, unknown> {
  const stats = digest.stats;
  const info = digest.buildInfo;
  const pts = isRecord(info.points) ? info.points : {};
  const locale = resolvePoe2ClassLocale(lang);
  const resolvedClassZh =
    locale !== null
      ? resolveLocalizedPoe2ClassName(
          readStringOr(info, "className"),
          readOptionalString(info, "classNameZh"),
          locale,
        )
      : info.classNameZh;
  const resolvedAscZh =
    locale !== null
      ? resolveLocalizedPoe2ClassName(
          readStringOr(info, "ascendClassName"),
          readOptionalString(info, "ascendClassNameZh"),
          locale,
        )
      : info.ascendClassNameZh;

  const offence: Record<string, number | string> = {};
  for (const key of OFFENCE_SUMMARY_KEYS) {
    if (stats[key] !== undefined && stats[key] !== null) {
      offence[key] = jsonSafeStat(stats[key]);
    }
  }
  const defence: Record<string, number | string> = {};
  for (const key of DEFENCE_SUMMARY_KEYS) {
    if (stats[key] !== undefined && stats[key] !== null) {
      defence[key] = jsonSafeStat(stats[key]);
    }
  }
  const hasNightguard = statFloat(stats.Nightguard) > 0;
  if (hasNightguard) {
    for (const [key] of NIGHTGUARD_STAT_KEYS) {
      if (stats[key] !== undefined && stats[key] !== null) {
        defence[key] = jsonSafeStat(stats[key]);
      }
    }
  }
  for (const momKey of [
    "sharedMindOverMatter",
    "PhysicalMindOverMatter",
    "FireMindOverMatter",
    "ColdMindOverMatter",
    "LightningMindOverMatter",
    "ChaosMindOverMatter",
  ] as const) {
    if (statFloat(stats[momKey]) > 0) {
      defence[momKey] = jsonSafeStat(stats[momKey]);
    }
  }
  if (statFloat(stats.ManaRecoup) > 0) {
    defence.ManaRecoup = jsonSafeStat(stats.ManaRecoup);
  }
  const eleMin = safeMinEleMaxHit(stats);
  if (eleMin !== null) {
    defence.EleMaxHit = eleMin;
  }

  const coreStats: Record<string, number | string> = {};
  for (const [key] of CORE_STAT_KEYS) {
    if (stats[key] !== undefined && stats[key] !== null) {
      coreStats[key] = jsonSafeStat(stats[key]);
    }
  }
  if (hasNightguard) {
    for (const [key] of NIGHTGUARD_STAT_KEYS) {
      if (stats[key] !== undefined && stats[key] !== null) {
        coreStats[key] = jsonSafeStat(stats[key]);
      }
    }
  }

  const pointsOut: Record<string, unknown> = {};
  for (const key of ["used", "usedMax", "ascUsed", "ascMax", "weaponSets"]) {
    if (pts[key] !== undefined && pts[key] !== null) {
      pointsOut[key] = pts[key];
    }
  }

  return {
    game: "poe2",
    build: {
      level: info.level,
      classId: info.classId,
      className: info.className,
      classNameZh: resolvedClassZh,
      ascendClassName: info.ascendClassName,
      ascendClassNameZh: resolvedAscZh,
      treeVersion: info.treeVersion,
      points: pointsOut,
    },
    primaryDpsKey: digest.primaryDpsKey,
    primaryDps: digest.primaryDps,
    totalEhp: digest.totalEhp,
    life: digest.life,
    spirit: digest.spirit,
    offence,
    defence,
    coreStats,
    warnings: [...digest.warnings],
  };
}

export function diffDigest(before: BuildDigest, after: BuildDigest): DigestDiff {
  const rows: StatDeltaRow[] = [];
  const diffKeys =
    statFloat(before.stats.Nightguard) > 0 || statFloat(after.stats.Nightguard) > 0
      ? [...CORE_STAT_KEYS, ...NIGHTGUARD_STAT_KEYS]
      : CORE_STAT_KEYS;
  for (const [key, label, unit] of diffKeys) {
    const bVal = before.stats[key];
    const aVal = after.stats[key];
    if ((bVal === undefined || bVal === null) && (aVal === undefined || aVal === null)) {
      continue;
    }

    const bf = parseNumericOrNull(bVal);
    const af = parseNumericOrNull(aVal);
    if (bf === null || af === null) {
      const bDisp = formatStatNumber(bVal);
      const aDisp = formatStatNumber(aVal);
      if (bDisp === aDisp) {
        continue;
      }
      rows.push({
        stat: key,
        label,
        unit,
        before: bDisp,
        after: aDisp,
        delta: null,
        pct: null,
        beforeStr: `${bDisp}${unit}`,
        afterStr: `${aDisp}${unit}`,
        deltaStr: formatStatDelta(bVal, aVal, unit),
      });
      continue;
    }

    if ((Number.isNaN(bf) && Number.isNaN(af)) || bf === af) {
      continue;
    }
    const bothFinite = Number.isFinite(bf) && Number.isFinite(af);
    if (bothFinite && Math.abs(af - bf) < 1e-4) {
      continue;
    }

    const deltaVal = bothFinite ? af - bf : null;
    const pct = bothFinite && Math.abs(bf) > 1e-6 ? ((af - bf) / Math.abs(bf)) * 100.0 : null;
    rows.push({
      stat: key,
      label,
      unit,
      before: Number.isFinite(bf) ? bf : formatStatNumber(bf),
      after: Number.isFinite(af) ? af : formatStatNumber(af),
      delta: deltaVal,
      pct,
      beforeStr: `${formatStatNumber(bf)}${unit}`,
      afterStr: `${formatStatNumber(af)}${unit}`,
      deltaStr: formatStatDelta(bf, af, unit),
    });
  }

  const bWarn = new Set(before.warnings);
  const aWarn = new Set(after.warnings);
  const newWarnings = [...aWarn].filter((w) => !bWarn.has(w)).sort();
  const resolvedWarnings = [...bWarn].filter((w) => !aWarn.has(w)).sort();

  return {
    deltas: rows,
    newWarnings,
    resolvedWarnings,
    allWarningsAfter: [...after.warnings],
    pointsBefore: cleanPointsRecord(before.buildInfo.points),
    pointsAfter: cleanPointsRecord(after.buildInfo.points),
  };
}
