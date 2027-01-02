// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readNumberOr,
  readOptionalNumber,
  readStringArray,
  readStringOr,
} from "@pob4agents/core";
import { pickLocalizedField, pickLocalizedNameList } from "../../display_lang.js";
import {
  formatEmptySocketSuffix,
  formatParentProtectedNote,
  formatTreeWarningLines,
} from "./tree_format.js";

function fmtSigned(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Number(value.toFixed(2)).toString();
  return value > 0 ? `+${rounded}` : rounded;
}

function formatHealthHintLines(healthHints: unknown): string[] {
  if (!isRecord(healthHints)) return [];
  const rawDeficits = isUnknownArray(healthHints.attributeDeficits)
    ? healthHints.attributeDeficits.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  if (rawDeficits.length === 0) return [];
  const parts = rawDeficits.map((d) => {
    const attr = readStringOr(d, "attribute", "Attr");
    const cur = Math.trunc(readNumberOr(d, "current", 0));
    const req = Math.trunc(readNumberOr(d, "required", 0));
    const def = Math.trunc(readNumberOr(d, "deficit", Math.max(0, req - cur)));
    return `${attr} ${cur}/${req} (-${def})`;
  });
  return [`- Attribute deficits: ${parts.join(", ")}`];
}

const MAX_PLAN_SECTION_MD_ROWS = 6;
const MAX_PLAN_PROTECTED_MD_ROWS = 4;

function formatPruneSection(
  prune: Readonly<Record<string, unknown>>,
  lang: string,
  uncapSafe: boolean,
  uncapProtected: boolean,
): string[] {
  const safe = isUnknownArray(prune.safe)
    ? prune.safe.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const prot = isUnknownArray(prune.protected)
    ? prune.protected.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const shownSafe = uncapSafe ? safe : safe.slice(0, MAX_PLAN_SECTION_MD_ROWS);
  const safeTotal = Math.max(
    safe.length,
    Math.trunc(readOptionalNumber(prune, "safeTotalCount") ?? safe.length),
  );
  const protTotal = Math.max(
    prot.length,
    Math.trunc(readOptionalNumber(prune, "protectedTotalCount") ?? prot.length),
  );
  const safeCountStr =
    safeTotal > shownSafe.length ? `${shownSafe.length}/${safeTotal}` : `${shownSafe.length}`;
  const shownProt = uncapProtected ? prot : prot.slice(0, MAX_PLAN_PROTECTED_MD_ROWS);
  const protCountStr =
    protTotal > shownProt.length ? `${shownProt.length}/${protTotal}` : `${shownProt.length}`;
  const evaluatedBranches =
    readOptionalNumber(prune, "evaluatedBranches") ?? readOptionalNumber(prune, "evaluatedCount");
  const totalEnumerated =
    readOptionalNumber(prune, "totalEnumeratedBranches") ??
    readOptionalNumber(prune, "totalBranchesFound");
  const evalScopeSuffix =
    evaluatedBranches !== undefined &&
    totalEnumerated !== undefined &&
    Math.trunc(totalEnumerated) > Math.trunc(evaluatedBranches)
      ? `; evaluated ${Math.trunc(evaluatedBranches)}/${Math.trunc(totalEnumerated)} branches`
      : "";
  const lines = [
    `#### (a) Safe Prune & Waste Cleanup (${safeCountStr} safe, ${protCountStr} protected${evalScopeSuffix})`,
  ];
  if (shownSafe.length === 0) {
    lines.push("- No zero-cost dead twigs, empty sockets, or low-ROI detours detected.");
  } else {
    for (const item of shownSafe) {
      const tier = readStringOr(item, "priorityTier", "safe");
      const name = pickLocalizedField(
        item,
        ["labelZh", "nameZh"],
        ["label", "name"],
        lang,
        "Branch",
      );
      const pts = Math.trunc(readNumberOr(item, "pointsFreed", 1));
      const dpsPct = readNumberOr(item, "dpsPct", 0);
      const ehpPct = readNumberOr(item, "ehpPct", 0);
      const gold = Math.trunc(readNumberOr(item, "goldRespecCost", 0));
      const ids = isUnknownArray(item.nodeIds)
        ? item.nodeIds.filter((n): n is number => typeof n === "number").slice(0, 6)
        : [];
      const idStr = ids.length > 0 ? ` [${ids.join(",")}${pts > ids.length ? ",..." : ""}]` : "";
      const emptySockSuffix = formatEmptySocketSuffix(item);
      const parentNote = formatParentProtectedNote(item, lang);
      lines.push(
        `- [${tier}] ${name}${emptySockSuffix}${idStr}: frees ${pts} pt${pts === 1 ? "" : "s"} | DPS ${fmtSigned(dpsPct)}% | EHP ${fmtSigned(ehpPct)}% | gold=${gold}${parentNote}`,
      );
    }
    if (safeTotal > shownSafe.length) {
      lines.push(
        `- ... and ${safeTotal - shownSafe.length} more safe candidate(s) (use \`--full\`, \`--limit\`, or \`pob2 tree prune\`).`,
      );
    }
  }
  if (shownProt.length > 0) {
    const protNotes = shownProt.map((p) => {
      const nm = pickLocalizedField(p, ["labelZh", "nameZh"], ["label", "name"], lang, "Branch");
      const tag =
        readStringOr(p, "protectionTag").trim() ||
        (isRecord(p.guardrails) ? readStringOr(p.guardrails, "protectionTag").trim() : "");
      return `${nm}${tag.length > 0 ? ` ${tag}` : ""}`;
    });
    const moreProt = protTotal > shownProt.length ? ` (+${protTotal - shownProt.length} more)` : "";
    lines.push(`- Protected (keep): ${protNotes.join(" | ")}${moreProt}`);
  }
  return lines;
}

function formatGlobalPassivesSection(
  globalSec: Readonly<Record<string, unknown>>,
  lang: string,
  full: boolean,
): string[] {
  const near = isUnknownArray(globalSec.near)
    ? globalSec.near.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const mid = isUnknownArray(globalSec.mid)
    ? globalSec.mid.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const far = isUnknownArray(globalSec.far)
    ? globalSec.far.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const nearTotal = Math.max(
    near.length,
    Math.trunc(readOptionalNumber(globalSec, "nearTotal") ?? near.length),
  );
  const midTotal = Math.max(
    mid.length,
    Math.trunc(readOptionalNumber(globalSec, "midTotal") ?? mid.length),
  );
  const farTotal = Math.max(
    far.length,
    Math.trunc(readOptionalNumber(globalSec, "farTotal") ?? far.length),
  );
  const scanned = Math.trunc(readNumberOr(globalSec, "scannedCount", 0));
  const lines = [`#### (b) Global Core Passives (Distance-Tiered, scanned=${scanned})`];

  const renderTier = (
    label: string,
    rows: readonly Record<string, unknown>[],
    total: number,
    isFar: boolean,
  ): void => {
    if (rows.length === 0) return;
    const shown = full ? rows : rows.slice(0, MAX_PLAN_SECTION_MD_ROWS);
    const countTag = total > shown.length ? ` (showing ${shown.length} of ${total})` : "";
    lines.push(`- **${label}**${countTag}:`);
    for (const r of shown) {
      const nid = Math.trunc(readNumberOr(r, "nodeId", 0));
      const nm = pickLocalizedField(r, ["nameZh"], ["name"], lang, `Node_${nid}`);
      const dist = Math.trunc(readNumberOr(r, "pathDist", 0));
      if (isFar) {
        const advice = readStringOr(
          r,
          "advice",
          "Do not path directly; use Amulet Instillation or jump jewel.",
        );
        lines.push(`  - ${nm} (#${nid}, ${dist} pts) — **do not path directly**: ${advice}`);
      } else {
        const dpsPerPt = readOptionalNumber(r, "dpsPctPerPt");
        const ehpPerPt = readOptionalNumber(r, "ehpPctPerPt");
        const ids = isUnknownArray(r.pathIds)
          ? r.pathIds.filter((n): n is number => typeof n === "number")
          : [];
        const metrics =
          dpsPerPt !== undefined && ehpPerPt !== undefined
            ? `DPS ${fmtSigned(dpsPerPt)}%/pt | EHP ${fmtSigned(ehpPerPt)}%/pt`
            : `power=${readNumberOr(r, "enginePower", 0).toFixed(1)}`;
        lines.push(`  - ${nm} (#${nid}, ${dist} pts): ${metrics} | path=[${ids.join(",")}]`);
      }
    }
    if (total > shown.length) {
      lines.push(
        `  - ... and ${total - shown.length} more (use \`--limit\` or \`pob2 data tree "<name>"\` to look up any unlisted notable/keystone).`,
      );
    } else if (isFar) {
      lines.push(
        '  - Tip: use `pob2 data tree "<name>"` to look up any notable/keystone not shown above.',
      );
    }
  };

  renderTier("Near (<=4 pts — Direct Take)", near, nearTotal, false);
  renderTier("Mid (5-9 pts — Reroute/Steiner)", mid, midTotal, false);
  renderTier("Far (>=10 pts — Instill / Jump Jewel ONLY)", far, farTotal, true);
  if (near.length === 0 && mid.length === 0 && far.length === 0) {
    lines.push("- (no positive-power unallocated notables/keystones found)");
  }
  return lines;
}

function formatWheelsSection(
  wheelsSec: Readonly<Record<string, unknown>>,
  lang: string,
  full: boolean,
): string[] {
  const wheels = isUnknownArray(wheelsSec.wheels)
    ? wheelsSec.wheels.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const shown = full ? wheels : wheels.slice(0, MAX_PLAN_SECTION_MD_ROWS);
  const countLabel =
    wheels.length > shown.length ? `${shown.length}/${wheels.length}` : `${wheels.length}`;
  const lines = [`#### (c) Nearest High-ROI Wheels (Minimal Notable Packages, top ${countLabel})`];
  if (shown.length === 0) {
    lines.push("- (no reachable wheel packages within point budget)");
    return lines;
  }
  for (let i = 0; i < shown.length; i += 1) {
    const w = shown[i];
    if (w === undefined) continue;
    const enNames = readStringArray(w, "notableNames");
    const zhNames = isUnknownArray(w.notableNamesZh)
      ? readStringArray(w, "notableNamesZh")
      : undefined;
    const label =
      pickLocalizedNameList(enNames, zhNames, lang).join(" + ") || readStringOr(w, "wheelId");
    const pts = Math.trunc(readNumberOr(w, "pointsNeeded", 1));
    const dpsPct = readNumberOr(w, "dpsPct", 0);
    const ehpPct = readNumberOr(w, "ehpPct", 0);
    const gpp = readNumberOr(w, "gainPerPoint", 0);
    const ids = isUnknownArray(w.pathNodeIds)
      ? w.pathNodeIds.filter((n): n is number => typeof n === "number")
      : [];
    const bonus = isRecord(w.postNotableSocketBonus)
      ? ` ${readStringOr(w.postNotableSocketBonus, "tag")}`
      : "";
    lines.push(
      `- #${i + 1} ${label}${bonus}: ${pts} pt${pts === 1 ? "" : "s"} | DPS ${fmtSigned(dpsPct)}% | EHP ${fmtSigned(ehpPct)}% | ${fmtSigned(gpp)}%/pt | path=[${ids.join(",")}]`,
    );
  }
  if (wheels.length > shown.length) {
    lines.push(
      `- ... and ${wheels.length - shown.length} more wheel(s) (pass \`--full\` or \`--limit\` to view all).`,
    );
  }
  return lines;
}

function formatSocketMetricBreakdown(s: Readonly<Record<string, unknown>>, cost: number): string {
  const dpsPct = readNumberOr(s, "dpsPct", 0);
  const ehpPct = readNumberOr(s, "ehpPct", 0);
  const pathDpsPct = readOptionalNumber(s, "pathDpsPct");
  const proxyDpsPct = readOptionalNumber(s, "proxyDpsPct");
  const pathEhpPct = readOptionalNumber(s, "pathEhpPct");
  const proxyEhpPct = readOptionalNumber(s, "proxyEhpPct");

  if (cost === 0 && proxyDpsPct !== undefined) {
    const ehpPart =
      proxyEhpPct !== undefined ? `proxy ${fmtSigned(proxyEhpPct)}%` : `${fmtSigned(ehpPct)}%`;
    return `DPS proxy ${fmtSigned(proxyDpsPct)}%, EHP ${ehpPart}`;
  }
  if (cost > 0 && pathDpsPct !== undefined && proxyDpsPct !== undefined) {
    const dpsPart = `DPS total ${fmtSigned(dpsPct)}% (path ${fmtSigned(pathDpsPct)}% + proxy ${fmtSigned(proxyDpsPct)}%)`;
    const ehpPart =
      pathEhpPct !== undefined && proxyEhpPct !== undefined && Math.abs(pathEhpPct) >= 0.01
        ? `EHP total ${fmtSigned(ehpPct)}% (path ${fmtSigned(pathEhpPct)}% + proxy ${fmtSigned(proxyEhpPct)}%)`
        : `EHP ${fmtSigned(ehpPct)}%`;
    return `${dpsPart}, ${ehpPart}`;
  }
  return `DPS ${fmtSigned(dpsPct)}%, EHP ${fmtSigned(ehpPct)}%`;
}

function formatSocketsSection(
  socketsSec: Readonly<Record<string, unknown>>,
  full: boolean,
): string[] {
  const sockets = isUnknownArray(socketsSec.sockets)
    ? socketsSec.sockets.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const shown = full ? sockets : sockets.slice(0, MAX_PLAN_SECTION_MD_ROWS);
  const tpl = isRecord(socketsSec.proxyTemplate)
    ? readStringOr(socketsSec.proxyTemplate, "summary", "[Proxy Benchmark] Rare Jewel")
    : "[Proxy Benchmark] Rare Jewel";
  const bestWheel = readNumberOr(socketsSec, "bestWheelScorePerPt", 0);
  const lines = [
    `#### (d) Jewel Socket ROI Traffic Light (${tpl} vs best wheel ${fmtSigned(bestWheel)}%/pt)`,
  ];
  if (shown.length === 0) {
    lines.push("- (no empty, nearby <=8pt, or long-detour jewel sockets detected)");
    return lines;
  }
  for (const s of shown) {
    const sid = Math.trunc(readNumberOr(s, "socketNodeId", 0));
    const light = readStringOr(s, "trafficLight", "yellow").toUpperCase();
    const cost = Math.trunc(readNumberOr(s, "travelCost", 0));
    const spp = readNumberOr(s, "scorePerPoint", 0);
    const bonus = readStringOr(s, "bonusTag").trim();
    const rawWarn = s.highTravelCostWarning;
    const hasWarnFlag =
      rawWarn === true || (typeof rawWarn === "string" && rawWarn.trim().length > 0);
    const rawVerdict = readStringOr(s, "verdict").trim();
    const verdict =
      hasWarnFlag && !rawVerdict.includes("[High Travel Cost Warning]")
        ? `[High Travel Cost Warning] ${rawVerdict}`
        : rawVerdict;
    const bonusPart = bonus.length > 0 ? ` ${bonus}` : "";
    const metricsPart = formatSocketMetricBreakdown(s, cost);
    lines.push(
      `- [${light}] Socket #${sid}${bonusPart} (${cost} pt${cost === 1 ? "" : "s"}): ${metricsPart}, ${fmtSigned(spp)}%/pt — ${verdict}`,
    );
  }
  if (sockets.length > shown.length) {
    lines.push(
      `- ... and ${sockets.length - shown.length} more socket(s) (pass \`--full\` or \`--limit\` to view all).`,
    );
  }
  return lines;
}

export function formatTreePlanMarkdown(
  res: Readonly<Record<string, unknown>>,
  fallbackMetric: string,
  lang = "en",
  options: {
    readonly full?: boolean | undefined;
    readonly hasExplicitLimit?: boolean | undefined;
  } = {},
): string {
  const uncapProtected = options.full !== false;
  const uncapSections = uncapProtected || options.hasExplicitLimit === true;
  const metric = readStringOr(res, "metric").trim() || fallbackMetric;
  const dpsKey = readStringOr(res, "dpsKey", "CombinedDPS");
  const baseDps = readNumberOr(res, "baseDps", 0);
  const baseEhp = readNumberOr(res, "baseEhp", 0);
  const allocCount = Math.trunc(readNumberOr(res, "allocatedCount", 0));
  const lines = [
    `### PoE2 Passive Tree Plan (metric=${metric}, ${dpsKey}=${baseDps.toFixed(1)}, EHP=${baseEhp.toFixed(1)}, allocated=${allocCount})`,
    ...formatTreeWarningLines(res),
    ...formatHealthHintLines(res.healthHints),
  ];

  if (isRecord(res.prune)) {
    lines.push("", ...formatPruneSection(res.prune, lang, uncapSections, uncapProtected));
  }
  if (isRecord(res.globalPassives)) {
    lines.push("", ...formatGlobalPassivesSection(res.globalPassives, lang, uncapSections));
  }
  if (isRecord(res.wheels)) {
    lines.push("", ...formatWheelsSection(res.wheels, lang, uncapSections));
  }
  if (isRecord(res.jewelSockets)) {
    lines.push("", ...formatSocketsSection(res.jewelSockets, uncapSections));
  }

  return lines.join("\n");
}
