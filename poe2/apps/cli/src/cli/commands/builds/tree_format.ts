// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readNumberOr,
  readOptionalNumber,
  readStringArray,
  readStringOr,
} from "@pob4agents/core";
import {
  pickLocalizedClassField,
  pickLocalizedField,
  pickLocalizedNameList,
} from "../../display_lang.js";
import { formatEngineWarningText } from "./engine_warnings_format.js";

const MAX_RANK_WHEELS_MD_ROWS = 10;
const MAX_PRUNE_SAFE_MD_ROWS = 12;
const MAX_PRUNE_PROTECTED_MD_ROWS = 8;
const MAX_ALLOCATED_NODES_MD_COMPACT = 30;

function formatCompactMetric(value: number): string {
  if (!Number.isFinite(value)) {
    return "0";
  }
  if (Math.abs(value) >= 100) {
    return value.toFixed(1);
  }
  return Number(value.toFixed(2)).toString();
}

function formatSignedMetric(value: number): string {
  const formatted = formatCompactMetric(value);
  return value > 0 ? `+${formatted}` : formatted;
}

function formatWeaponSetPoints(points: Readonly<Record<string, unknown>>): string | null {
  const rawWs = points.weaponSets;
  if (isUnknownArray(rawWs) && rawWs.length >= 2) {
    const ws1 = isRecord(rawWs[0]) ? rawWs[0] : null;
    const ws2 = isRecord(rawWs[1]) ? rawWs[1] : null;
    const u1 = ws1 !== null ? readOptionalNumber(ws1, "used") : undefined;
    const u2 = ws2 !== null ? readOptionalNumber(ws2, "used") : undefined;
    if (u1 !== undefined && u2 !== undefined) {
      const m1 = ws1 !== null ? readOptionalNumber(ws1, "max") : undefined;
      const m2 = ws2 !== null ? readOptionalNumber(ws2, "max") : undefined;
      const s1 = m1 !== undefined ? `${Math.trunc(u1)}/${Math.trunc(m1)}` : `${Math.trunc(u1)}`;
      const s2 = m2 !== undefined ? `${Math.trunc(u2)}/${Math.trunc(m2)}` : `${Math.trunc(u2)}`;
      const parts = [`WS1 ${s1}`, `WS2 ${s2}`];
      const ws3 = rawWs.length >= 3 && isRecord(rawWs[2]) ? rawWs[2] : null;
      const u3 = ws3 !== null ? readOptionalNumber(ws3, "used") : undefined;
      if (u3 !== undefined && Math.trunc(u3) > 0) {
        const m3 = ws3 !== null ? readOptionalNumber(ws3, "max") : undefined;
        const s3 = m3 !== undefined ? `${Math.trunc(u3)}/${Math.trunc(m3)}` : `${Math.trunc(u3)}`;
        parts.push(`WS3 ${s3}`);
      }
      return parts.join(" / ");
    }
  }
  if (isRecord(rawWs)) {
    const u1 = readOptionalNumber(rawWs, "set1") ?? readOptionalNumber(rawWs, "1");
    const u2 = readOptionalNumber(rawWs, "set2") ?? readOptionalNumber(rawWs, "2");
    const u3 = readOptionalNumber(rawWs, "set3") ?? readOptionalNumber(rawWs, "3");
    const hasWs3 = u3 !== undefined && Math.trunc(u3) > 0;
    if (u1 !== undefined || u2 !== undefined || hasWs3) {
      const parts: string[] = [];
      if (u1 !== undefined) parts.push(`WS1 ${Math.trunc(u1)}`);
      if (u2 !== undefined) parts.push(`WS2 ${Math.trunc(u2)}`);
      if (hasWs3) parts.push(`WS3 ${Math.trunc(u3)}`);
      return parts.join(" / ");
    }
  }
  const topWs1 = readOptionalNumber(points, "weaponSet1Used");
  const topWs2 = readOptionalNumber(points, "weaponSet2Used");
  const topWs3 = readOptionalNumber(points, "weaponSet3Used");
  const hasTopWs3 = topWs3 !== undefined && Math.trunc(topWs3) > 0;
  if (topWs1 !== undefined || topWs2 !== undefined || hasTopWs3) {
    const parts: string[] = [];
    if (topWs1 !== undefined) parts.push(`WS1 ${Math.trunc(topWs1)}`);
    if (topWs2 !== undefined) parts.push(`WS2 ${Math.trunc(topWs2)}`);
    if (hasTopWs3) parts.push(`WS3 ${Math.trunc(topWs3)}`);
    return parts.join(" / ");
  }
  return null;
}

function formatPointsBreakdownLine(rawPoints: unknown): string | null {
  if (!isRecord(rawPoints)) {
    return null;
  }
  const parts: string[] = [];
  const used = readOptionalNumber(rawPoints, "used");
  const usedMax =
    readOptionalNumber(rawPoints, "usedMax") ?? readOptionalNumber(rawPoints, "total");
  if (used !== undefined && usedMax !== undefined) {
    const u = Math.trunc(used);
    const m = Math.trunc(usedMax);
    const diff = m - u;
    const suffix =
      diff > 0 ? ` (${diff} unallocated)` : diff < 0 ? ` (${Math.abs(diff)} over)` : "";
    parts.push(`Passives ${u}/${m}${suffix}`);
  } else if (used !== undefined) {
    parts.push(`Passives ${Math.trunc(used)}`);
  }

  const wsPart = formatWeaponSetPoints(rawPoints);
  if (wsPart !== null) {
    parts.push(wsPart);
  }

  const ascUsed =
    readOptionalNumber(rawPoints, "ascUsed") ?? readOptionalNumber(rawPoints, "ascendancyUsed");
  const ascMax =
    readOptionalNumber(rawPoints, "ascMax") ?? readOptionalNumber(rawPoints, "ascendancyTotal");
  if (ascUsed !== undefined && ascMax !== undefined) {
    parts.push(`Ascendancy ${Math.trunc(ascUsed)}/${Math.trunc(ascMax)}`);
  } else if (ascUsed !== undefined) {
    parts.push(`Ascendancy ${Math.trunc(ascUsed)}`);
  }

  const sockets = readOptionalNumber(rawPoints, "sockets");
  if (sockets !== undefined && sockets >= 0) {
    parts.push(`Jewel sockets ${Math.trunc(sockets)}`);
  }

  if (parts.length > 0) {
    return `- Points: ${parts.join(" | ")}`;
  }

  const display = readStringOr(rawPoints, "display").trim();
  return display.length > 0 ? `- Points: ${display}` : null;
}

export function formatTreeInspectMarkdown(
  res: Readonly<Record<string, unknown>>,
  lang = "en",
  options: { readonly full?: boolean | undefined } = {},
): string {
  const full = options.full === true;
  const cls = pickLocalizedClassField(res, "classNameZh", "className", lang, "Unknown");
  const asc = pickLocalizedClassField(res, "ascendClassNameZh", "ascendClassName", lang, "None");
  const lines = [
    `### PoE2 Passive Tree — ${cls} / ${asc}`,
    `- Allocated nodes: ${Math.trunc(readNumberOr(res, "allocatedCount", 0))}`,
  ];
  const pointsLine = formatPointsBreakdownLine(res.points);
  if (pointsLine !== null) {
    lines.push(pointsLine);
  }
  const specs = isUnknownArray(res.specs)
    ? res.specs.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  if (specs.length > 1) {
    const parts = specs.map((s) => {
      const id = s.id !== undefined ? String(s.id) : "?";
      const title = readStringOr(s, "title").trim() || `#${id}`;
      return `${s.active === true ? "*" : ""}#${id} ${title}`;
    });
    lines.push(`- Tree Specs (${specs.length}): ${parts.join(" | ")}`);
  }
  const renderNotableGroup = (heading: string, raw: unknown): void => {
    const items = isUnknownArray(raw)
      ? raw.filter((n): n is Record<string, unknown> => isRecord(n))
      : [];
    if (items.length === 0) return;
    lines.push(`- ${heading} (${items.length}):`);
    for (const item of items) {
      const nm = pickLocalizedField(item, ["nameZh"], ["name"], lang, "Notable");
      const nid = readOptionalNumber(item, "nodeId");
      const idSuffix = nid !== undefined && nid > 0 ? ` (#${Math.trunc(nid)})` : "";
      const stats = readStringArray(item, "stats");
      const statPart = stats.length > 0 ? ` — ${stats.join("; ")}` : "";
      lines.push(`  - ${nm}${idSuffix}${statPart}`);
    }
  };
  renderNotableGroup("Ascendancy Notables", res.ascendancyNotables);
  renderNotableGroup("Keystones", res.keystones);
  const allocIds = isUnknownArray(res.allocatedNodes)
    ? res.allocatedNodes
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0)
        .map((n) => Math.trunc(n))
    : [];
  if (allocIds.length > 0) {
    if (!full && allocIds.length > MAX_ALLOCATED_NODES_MD_COMPACT) {
      const shown = allocIds.slice(0, MAX_ALLOCATED_NODES_MD_COMPACT);
      const omitted = allocIds.length - shown.length;
      lines.push(
        `- Allocated node IDs (${allocIds.length}): ${shown.join(", ")}, ... (+${omitted} more; pass \`--full\` to show all)`,
      );
    } else {
      lines.push(`- Allocated node IDs (${allocIds.length}): ${allocIds.join(", ")}`);
    }
  }
  const engWarns: readonly unknown[] = isUnknownArray(res.engineWarnings) ? res.engineWarnings : [];
  const seenEngWarns = new Set<string>();
  for (const w of engWarns) {
    const text = formatEngineWarningText(w);
    if (text !== null && !seenEngWarns.has(text)) {
      seenEngWarns.add(text);
      lines.push(`- [engine] ${text}`);
    }
  }
  if (isRecord(res.treeHealthHints) && res.treeHealthHints.hasIssues === true) {
    const hintLines = readStringArray(res.treeHealthHints, "summaryLines");
    for (const hl of hintLines.slice(0, 2)) {
      lines.push(hl);
    }
  }
  return lines.join("\n");
}

export function formatTreeRankWheelsMarkdown(
  res: Readonly<Record<string, unknown>>,
  fallbackMetric: string,
  lang = "en",
  options: { readonly full?: boolean | undefined } = {},
): string {
  const full = options.full === true;
  const metric = readStringOr(res, "metric").trim() || fallbackMetric;
  const wheels: readonly unknown[] = isUnknownArray(res.wheels) ? res.wheels : [];
  const rowCap = full ? wheels.length : MAX_RANK_WHEELS_MD_ROWS;
  const lines = [`### PoE2 Tree Wheel Ranking (${metric}, ${wheels.length} wheel(s))`];
  if (wheels.length === 0) {
    lines.push("- (no reachable unallocated wheels within point budget)");
  } else {
    for (let i = 0; i < Math.min(wheels.length, rowCap); i += 1) {
      const wheel = wheels[i];
      if (!isRecord(wheel)) continue;
      const wheelId = readStringOr(wheel, "wheelId").trim();
      const enNames = readStringArray(wheel, "notableNames");
      const zhNames = isUnknownArray(wheel.notableNamesZh)
        ? readStringArray(wheel, "notableNamesZh")
        : undefined;
      const notableNames = pickLocalizedNameList(enNames, zhNames, lang);
      const label =
        notableNames.length > 0 ? notableNames.join(" + ") : wheelId || `wheel_${i + 1}`;
      const idTag = wheelId.length > 0 && notableNames.length > 0 ? ` (${wheelId})` : "";
      const pts = Math.trunc(readNumberOr(wheel, "pointsNeeded", 0));
      const gain = readNumberOr(wheel, "totalMetricGain", 0);
      const gpp = readNumberOr(wheel, "gainPerPoint", 0);
      const rowMetric = readStringOr(wheel, "metricName").trim() || metric;
      const bonusTag = isRecord(wheel.postNotableSocketBonus)
        ? ` ${readStringOr(wheel.postNotableSocketBonus, "tag").trim()}`
        : "";
      const dpsPct = readOptionalNumber(wheel, "dpsPct");
      const ehpPct = readOptionalNumber(wheel, "ehpPct");
      const detail =
        dpsPct !== undefined && ehpPct !== undefined
          ? `DPS ${formatSignedMetric(dpsPct)}% | EHP ${formatSignedMetric(ehpPct)}% | ${pts} pt${pts === 1 ? "" : "s"} | ${formatCompactMetric(gpp)}%/pt`
          : `${formatSignedMetric(gain)} ${rowMetric} | ${pts} pt${pts === 1 ? "" : "s"} | ${formatCompactMetric(gpp)}/pt`;
      lines.push(`- #${i + 1} ${label}${idTag}${bonusTag}: ${detail}`);
    }
    if (wheels.length > rowCap) {
      lines.push(
        `- ... ${wheels.length - rowCap} more wheel(s) (use \`--full\`, \`--limit\`, or \`--json\`)`,
      );
    }
  }
  const warns: readonly unknown[] = isUnknownArray(res.warnings) ? res.warnings : [];
  for (const w of warns) {
    if (typeof w === "string" && w.trim().length > 0) {
      lines.push(`- [warning] ${w.trim()}`);
    }
  }
  return lines.join("\n");
}

export function formatTreeWarningLines(res: Readonly<Record<string, unknown>>): string[] {
  const warns = isUnknownArray(res.warnings)
    ? res.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
    : [];
  return warns.map((w) => `> ${w.trim()}`);
}

export function formatEmptySocketSuffix(item: Readonly<Record<string, unknown>>): string {
  const empIds = isUnknownArray(item.includesEmptySocketIds)
    ? item.includesEmptySocketIds
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
        .map((n) => Math.trunc(n))
    : [];
  if (empIds.length === 0) return "";
  return ` (includes empty socket #${empIds.join(", #")})`;
}

export function formatParentProtectedNote(
  item: Readonly<Record<string, unknown>>,
  lang: string,
): string {
  if (!isRecord(item.parentProtectedCluster)) return "";
  const p = item.parentProtectedCluster;
  const pts = Math.trunc(readNumberOr(item, "pointsFreed", 1));
  const parentPts = Math.trunc(readNumberOr(p, "pointsFreed", 0));
  const rootId = Math.trunc(readNumberOr(p, "rootNodeId", 0));
  const rootName = pickLocalizedField(p, ["rootNameZh"], ["rootName"], lang, `Node_${rootId}`);
  const blockedBy = readStringArray(p, "blockedBy");
  const reasons = blockedBy.length > 0 ? blockedBy.join("; ") : "guardrails";
  if (parentPts <= pts) {
    const unit = parentPts === 1 ? "node" : "cluster";
    return ` | overlaps protected ${parentPts}pt ${unit} (#${rootId} ${rootName}): ${reasons}`;
  }
  const prefix = pts === 1 ? "leaf safe to drop" : "sub-branch safe to drop";
  return ` | ${prefix}; parent ${parentPts}pt cluster (#${rootId} ${rootName}) protected: ${reasons}`;
}

export function formatTreePruneMarkdown(
  res: Readonly<Record<string, unknown>>,
  fallbackMetric: string,
  lang = "en",
  options: {
    readonly full?: boolean | undefined;
    readonly hasExplicitLimit?: boolean | undefined;
  } = {},
): string {
  const full = options.full === true;
  const uncapSafe = full || options.hasExplicitLimit === true;
  const metric = readStringOr(res, "metric").trim() || fallbackMetric;
  const safeCands: readonly unknown[] = isUnknownArray(res.safeCandidates)
    ? res.safeCandidates
    : isUnknownArray(res.candidates)
      ? res.candidates
      : [];
  const protectedCands: readonly unknown[] = isUnknownArray(res.protectedCandidates)
    ? res.protectedCandidates
    : [];
  const safeTotal = Math.trunc(readOptionalNumber(res, "safeTotalCount") ?? safeCands.length);
  const protTotal = Math.trunc(
    readOptionalNumber(res, "protectedTotalCount") ?? protectedCands.length,
  );
  const warningLines = formatTreeWarningLines(res);

  const formatRow = (c: unknown): string[] => {
    if (!isRecord(c)) return [];
    const nid = readNumberOr(c, "nodeId", 0);
    const name = pickLocalizedField(c, ["nameZh"], ["name"], lang, `Node_${nid}`);
    const pts = readNumberOr(c, "pointsFreed", 1);
    const gold = readNumberOr(c, "goldRespecCost", 0);
    const tier = readStringOr(c, "priorityTier").trim();
    const tierBadge = tier.length > 0 && tier !== "protected" ? `[${tier}] ` : "";
    const protTag = readStringOr(c, "protectionTag").trim();
    const protSuffix = protTag.length > 0 ? ` ${protTag}` : "";
    const emptySockSuffix = formatEmptySocketSuffix(c);
    const parentNote = formatParentProtectedNote(c, lang);
    const dpsPct = readOptionalNumber(c, "dpsPct");
    const ehpPct = readOptionalNumber(c, "ehpPct");
    if (dpsPct !== undefined && ehpPct !== undefined) {
      const guard =
        isRecord(c.guardrails) && isUnknownArray(c.guardrails.violations)
          ? c.guardrails.violations.filter((v): v is string => typeof v === "string")
          : [];
      const violPart = guard.length > 0 ? ` | guardrails: ${guard.join("; ")}` : "";
      return [
        `- ${tierBadge}#${nid} ${name}${emptySockSuffix} (frees ${pts} pt${pts === 1 ? "" : "s"}, DPS ${formatSignedMetric(dpsPct)}%, EHP ${formatSignedMetric(ehpPct)}%, gold=${gold})${protSuffix}${violPart}${parentNote}`,
      ];
    }
    const loss = readNumberOr(c, "metricLoss", 0);
    const lpp = readNumberOr(c, "lossPerPoint", 0);
    return [
      `- #${nid} ${name}${emptySockSuffix} (frees ${pts} pt, loss=${loss.toFixed(1)}, loss/pt=${lpp.toFixed(1)}, gold=${gold})${parentNote}`,
    ];
  };

  const shownSafe = uncapSafe ? safeCands : safeCands.slice(0, MAX_PRUNE_SAFE_MD_ROWS);
  const rows = shownSafe.flatMap(formatRow);
  const safeCountText =
    safeTotal > shownSafe.length
      ? `showing ${shownSafe.length} of ${safeTotal} safe candidate(s)`
      : `${safeCands.length} safe candidate(s)`;
  const evaluatedBranches =
    readOptionalNumber(res, "evaluatedBranches") ?? readOptionalNumber(res, "evaluatedCount");
  const totalEnumerated =
    readOptionalNumber(res, "totalEnumeratedBranches") ??
    readOptionalNumber(res, "totalBranchesFound");
  const evalScopeSuffix =
    evaluatedBranches !== undefined &&
    totalEnumerated !== undefined &&
    Math.trunc(totalEnumerated) > Math.trunc(evaluatedBranches)
      ? `; evaluated ${Math.trunc(evaluatedBranches)}/${Math.trunc(totalEnumerated)} branches`
      : "";
  const lines = [
    `### PoE2 Tree Prune Candidates (${metric}, ${safeCountText}${evalScopeSuffix})`,
    ...warningLines,
    ...(rows.length > 0 ? rows : ["- (no safe prunable branches within current guardrail limits)"]),
  ];
  if (safeTotal > shownSafe.length) {
    lines.push(
      `- ... and ${safeTotal - shownSafe.length} more safe candidate(s) (use \`--full\` or \`--limit\`)`,
    );
  }
  if (protectedCands.length > 0) {
    const shownProt = full ? protectedCands : protectedCands.slice(0, MAX_PRUNE_PROTECTED_MD_ROWS);
    const protCountText =
      protTotal > shownProt.length
        ? `showing ${shownProt.length} of ${protTotal}`
        : `${protectedCands.length}`;
    lines.push(
      `#### Protected Branches (${protCountText}, NOT safe zero-cost prunes)`,
      ...shownProt.flatMap(formatRow),
    );
    if (protTotal > shownProt.length) {
      lines.push(
        `- ... and ${protTotal - shownProt.length} more protected branch(es) (pass \`--full\` to view all)`,
      );
    }
  }
  return lines.join("\n");
}

export function formatTreeWeaponSetClearMarkdown(res: Readonly<Record<string, unknown>>): string {
  const ws = Math.trunc(readNumberOr(res, "weaponSet", 0));
  const applied = res.applied === true;
  const count = Math.trunc(readNumberOr(res, "removedNodeCount", 0));
  const target = readStringOr(res, "target", "main");
  const verb = applied ? "Cleared" : "Dry-run preview: would clear";
  const lines = [
    `### PoE2 Weapon Set Clear — WS${ws} (slot \`${target}\`)`,
    `- ${verb} ${count} exclusive WS${ws} passive node(s).`,
  ];
  const pointsLine = formatPointsBreakdownLine(res.points);
  if (pointsLine !== null) {
    lines.push(pointsLine);
  }
  if (!applied) {
    lines.push(`- Re-run with \`--apply\` to commit this change (reversible via \`pob2 undo\`).`);
  }
  for (const w of formatTreeWarningLines(res)) {
    lines.push(w);
  }
  return lines.join("\n");
}
