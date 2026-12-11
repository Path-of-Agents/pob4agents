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

function fmtSigned(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Number(value.toFixed(2)).toString();
  return value > 0 ? `+${rounded}` : rounded;
}

function formatPruneSection(prune: Readonly<Record<string, unknown>>, lang: string): string[] {
  const safe = isUnknownArray(prune.safe)
    ? prune.safe.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const prot = isUnknownArray(prune.protected)
    ? prune.protected.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const lines = [
    `#### (a) Safe Prune & Waste Cleanup (${safe.length} safe, ${prot.length} protected)`,
  ];
  if (safe.length === 0) {
    lines.push("- No zero-cost dead twigs, empty sockets, or low-ROI detours detected.");
  } else {
    for (const item of safe.slice(0, 8)) {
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
      lines.push(
        `- [${tier}] ${name}${idStr}: frees ${pts} pt${pts === 1 ? "" : "s"} | DPS ${fmtSigned(dpsPct)}% | EHP ${fmtSigned(ehpPct)}% | gold=${gold}`,
      );
    }
  }
  if (prot.length > 0) {
    const protNotes = prot.slice(0, 4).map((p) => {
      const nm = pickLocalizedField(p, ["labelZh", "nameZh"], ["label", "name"], lang, "Branch");
      const tag =
        readStringOr(p, "protectionTag").trim() ||
        (isRecord(p.guardrails) ? readStringOr(p.guardrails, "protectionTag").trim() : "");
      return `${nm}${tag.length > 0 ? ` ${tag}` : ""}`;
    });
    lines.push(`- Protected (keep): ${protNotes.join(" | ")}`);
  }
  return lines;
}

function formatGlobalPassivesSection(
  globalSec: Readonly<Record<string, unknown>>,
  lang: string,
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
  const scanned = Math.trunc(readNumberOr(globalSec, "scannedCount", 0));
  const lines = [`#### (b) Global Core Passives (Distance-Tiered, scanned=${scanned})`];

  const renderTier = (
    label: string,
    rows: readonly Record<string, unknown>[],
    isFar: boolean,
  ): void => {
    if (rows.length === 0) return;
    lines.push(`- **${label}**:`);
    for (const r of rows.slice(0, 5)) {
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
  };

  renderTier("Near (<=4 pts — Direct Take)", near, false);
  renderTier("Mid (5-9 pts — Reroute/Steiner)", mid, false);
  renderTier("Far (>=10 pts — Instill / Jump Jewel ONLY)", far, true);
  if (near.length === 0 && mid.length === 0 && far.length === 0) {
    lines.push("- (no positive-power unallocated notables/keystones found)");
  }
  return lines;
}

function formatWheelsSection(wheelsSec: Readonly<Record<string, unknown>>, lang: string): string[] {
  const wheels = isUnknownArray(wheelsSec.wheels)
    ? wheelsSec.wheels.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const lines = [
    `#### (c) Nearest High-ROI Wheels (Minimal Notable Packages, top ${wheels.length})`,
  ];
  if (wheels.length === 0) {
    lines.push("- (no reachable wheel packages within point budget)");
    return lines;
  }
  for (let i = 0; i < Math.min(wheels.length, 8); i += 1) {
    const w = wheels[i];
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
  return lines;
}

function formatSocketsSection(socketsSec: Readonly<Record<string, unknown>>): string[] {
  const sockets = isUnknownArray(socketsSec.sockets)
    ? socketsSec.sockets.filter((x): x is Record<string, unknown> => isRecord(x))
    : [];
  const tpl = isRecord(socketsSec.proxyTemplate)
    ? readStringOr(socketsSec.proxyTemplate, "summary", "[Proxy Benchmark] Rare Jewel")
    : "[Proxy Benchmark] Rare Jewel";
  const bestWheel = readNumberOr(socketsSec, "bestWheelScorePerPt", 0);
  const lines = [
    `#### (d) Jewel Socket ROI Traffic Light (${tpl} vs best wheel ${fmtSigned(bestWheel)}%/pt)`,
  ];
  if (sockets.length === 0) {
    lines.push("- (no empty, nearby <=8pt, or long-detour jewel sockets detected)");
    return lines;
  }
  for (const s of sockets.slice(0, 8)) {
    const sid = Math.trunc(readNumberOr(s, "socketNodeId", 0));
    const light = readStringOr(s, "trafficLight", "yellow").toUpperCase();
    const cost = Math.trunc(readNumberOr(s, "travelCost", 0));
    const dpsPct = readNumberOr(s, "dpsPct", 0);
    const ehpPct = readNumberOr(s, "ehpPct", 0);
    const spp = readNumberOr(s, "scorePerPoint", 0);
    const bonus = readStringOr(s, "bonusTag").trim();
    const warn = readStringOr(s, "highTravelCostWarning").trim();
    const verdict = readStringOr(s, "verdict").trim();
    const bonusPart = bonus.length > 0 ? ` ${bonus}` : "";
    const warnPart = warn.length > 0 ? ` | ${warn}` : "";
    lines.push(
      `- [${light}] Socket #${sid}${bonusPart} (${cost} pt${cost === 1 ? "" : "s"}): DPS ${fmtSigned(dpsPct)}%, EHP ${fmtSigned(ehpPct)}%, ${fmtSigned(spp)}%/pt — ${verdict}${warnPart}`,
    );
  }
  return lines;
}

export function formatTreePlanMarkdown(
  res: Readonly<Record<string, unknown>>,
  fallbackMetric: string,
  lang = "en",
): string {
  const metric = readStringOr(res, "metric").trim() || fallbackMetric;
  const dpsKey = readStringOr(res, "dpsKey", "CombinedDPS");
  const baseDps = readNumberOr(res, "baseDps", 0);
  const baseEhp = readNumberOr(res, "baseEhp", 0);
  const allocCount = Math.trunc(readNumberOr(res, "allocatedCount", 0));
  const lines = [
    `### PoE2 Passive Tree Plan (metric=${metric}, ${dpsKey}=${baseDps.toFixed(1)}, EHP=${baseEhp.toFixed(1)}, allocated=${allocCount})`,
  ];

  const warns = isUnknownArray(res.warnings)
    ? res.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
    : [];
  for (const w of warns) {
    lines.push(`> ${w.trim()}`);
  }

  if (isRecord(res.prune)) {
    lines.push("", ...formatPruneSection(res.prune, lang));
  }
  if (isRecord(res.globalPassives)) {
    lines.push("", ...formatGlobalPassivesSection(res.globalPassives, lang));
  }
  if (isRecord(res.wheels)) {
    lines.push("", ...formatWheelsSection(res.wheels, lang));
  }
  if (isRecord(res.jewelSockets)) {
    lines.push("", ...formatSocketsSection(res.jewelSockets));
  }

  return lines.join("\n");
}
