// SPDX-License-Identifier: GPL-3.0-only
import { isRecord, readNumberOr, readStringOr } from "@pob4agents/core";
import { MAX_WEAPON_SET_POINTS } from "@pob4agents/schema";

function readNumArray(obj: Readonly<Record<string, unknown>>, key: string): number[] {
  const raw = obj[key];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((n): n is number => typeof n === "number" && Number.isFinite(n))
    .map((n) => Math.trunc(n));
}

export function formatTreeSteinerMarkdown(res: Readonly<Record<string, unknown>>): string {
  const algo = readStringOr(res, "algorithm");
  const algoTag = algo.length > 0 ? ` (${algo})` : "";
  const totalPoints = readNumberOr(res, "totalPoints", 0);
  const addedNodeIds = readNumArray(res, "addedNodeIds");
  const unreachable = readNumArray(res, "unreachableTargets");
  const lines = [
    `### PoE2 Steiner Tree Path${algoTag}: +${totalPoints} pts -> [${addedNodeIds.join(", ")}]`,
  ];
  if (unreachable.length > 0) {
    lines.push(`- Unreachable targets: [${unreachable.join(", ")}]`);
  }
  return lines.join("\n");
}

export function formatTreeSteinerBatchMarkdown(
  results: readonly Readonly<Record<string, unknown>>[],
): string {
  const lines = [`### PoE2 Batch Steiner Tree Paths (${results.length} queries)`];
  for (let i = 0; i < results.length; i += 1) {
    const r = results[i];
    if (r === undefined) continue;
    const label = readStringOr(r, "label") || `Query #${i + 1}`;
    const pts = readNumberOr(r, "totalPoints", 0);
    const added = readNumArray(r, "addedNodeIds");
    const unreach = readNumArray(r, "unreachableTargets");
    const unreachPart = unreach.length > 0 ? ` | unreachable=[${unreach.join(", ")}]` : "";
    lines.push(`- **${label}**: +${pts} pts -> [${added.join(", ")}]${unreachPart}`);
  }
  return lines.join("\n");
}

function formatSingleRouteStageLines(
  stage: Readonly<Record<string, unknown>>,
  headingPrefix = "###",
): string[] {
  const title = readStringOr(stage, "title");
  const mode = stage.validatedOnly === true ? "Validate" : "Route";
  const ok = stage.ok === true;
  const pts = isRecord(stage.points) ? stage.points : {};
  const sharedPts = readNumberOr(pts, "sharedPoints", 0);
  const ascPts = readNumberOr(pts, "ascendancyPoints", 0);
  const ws1Pts = readNumberOr(pts, "ws1Points", 0);
  const ws2Pts = readNumberOr(pts, "ws2Points", 0);
  const ws3Pts = readNumberOr(pts, "ws3Points", 0);
  const wsCap = readNumberOr(pts, "wsCap", MAX_WEAPON_SET_POINTS);
  const wsCount = readNumberOr(pts, "weaponSetCount", 2);
  const totalPassive = readNumberOr(pts, "totalPassivePoints", sharedPts);

  const label = title.length > 0 ? ` — ${title}` : "";
  const statusTag = ok ? "OK" : "ISSUES";
  const wsSummary =
    wsCount === 3 || ws3Pts > 0
      ? `WS1=${ws1Pts}/${wsCap}, WS2=${ws2Pts}/${wsCap}, WS3=${ws3Pts}/${wsCap}`
      : `WS1=${ws1Pts}/${wsCap}, WS2=${ws2Pts}/${wsCap}`;
  const ascSummary = ascPts > 0 ? `, Asc=${ascPts}` : "";
  const lines = [
    `${headingPrefix} PoE2 Tree ${mode}${label} [${statusTag}] (Total=${totalPassive} pts: Shared=${sharedPts}${ascSummary}, ${wsSummary})`,
  ];

  const shared = readNumArray(stage, "shared");
  const ws1 = readNumArray(stage, "ws1");
  const ws2 = readNumArray(stage, "ws2");
  const ws3 = readNumArray(stage, "ws3");
  lines.push(`- Shared (${shared.length} nodes): [${shared.join(", ")}]`);
  if (ws1.length > 0) lines.push(`- WS1 (${ws1.length}): [${ws1.join(", ")}]`);
  if (ws2.length > 0) lines.push(`- WS2 (${ws2.length}): [${ws2.join(", ")}]`);
  if (ws3.length > 0) lines.push(`- WS3 (${ws3.length}): [${ws3.join(", ")}]`);

  const unknown = readNumArray(stage, "unknownNodeIds");
  if (unknown.length > 0) lines.push(`- Unknown nodes: [${unknown.join(", ")}]`);

  if (isRecord(stage.unreachable)) {
    for (const k of ["shared", "ws1", "ws2", "ws3"] as const) {
      const list = readNumArray(stage.unreachable, k);
      if (list.length > 0) lines.push(`- Unreachable (${k}): [${list.join(", ")}]`);
    }
  }
  if (Array.isArray(stage.overCap)) {
    for (const oc of stage.overCap) {
      if (isRecord(oc)) {
        lines.push(
          `- Over cap (WS${readNumberOr(oc, "set", 0)}): ${readNumberOr(oc, "used", 0)}/${readNumberOr(oc, "cap", wsCap)} (+${readNumberOr(oc, "overBy", 0)})`,
        );
      }
    }
  }
  if (Array.isArray(stage.conflicts)) {
    for (const c of stage.conflicts) {
      if (isRecord(c)) {
        const sets = Array.isArray(c.sets) ? c.sets.join(",") : "";
        lines.push(
          `- Conflict (${readStringOr(c, "kind")}): node #${readNumberOr(c, "nodeId", 0)} across sets [${sets}]`,
        );
      }
    }
  }
  if (Array.isArray(stage.ineligible)) {
    for (const ie of stage.ineligible) {
      if (isRecord(ie)) {
        lines.push(
          `- Ineligible (WS${readNumberOr(ie, "set", 0)}): node #${readNumberOr(ie, "nodeId", 0)} (${readStringOr(ie, "reason")})`,
        );
      }
    }
  }
  const bridges = readNumArray(stage, "bridgeCandidates");
  if (bridges.length > 0) {
    lines.push(
      `- Shared bridge candidates (pass \`--auto-promote-bridges\` to promote): [${bridges.join(", ")}]`,
    );
  }
  if (isRecord(stage.validation)) {
    const dropped = readNumArray(stage.validation, "droppedIfLoaded");
    if (dropped.length > 0) {
      lines.push(`- Dropped if loaded in PoB2: [${dropped.join(", ")}]`);
    }
  }
  if (typeof stage.xmlSnippet === "string" && stage.xmlSnippet.length > 0) {
    lines.push("```xml", stage.xmlSnippet, "```");
  }
  if (Array.isArray(stage.warnings)) {
    for (const w of stage.warnings) {
      if (typeof w === "string" && w.length > 0) lines.push(`- [warning] ${w}`);
    }
  }
  return lines;
}

export function formatTreeRouteMarkdown(res: Readonly<Record<string, unknown>>): string {
  const lines: string[] = [];
  if (Array.isArray(res.stages)) {
    lines.push(`### PoE2 Batch Tree Route (${res.stages.length} stage(s))`);
    for (const st of res.stages) {
      if (isRecord(st)) {
        lines.push(...formatSingleRouteStageLines(st, "####"));
      }
    }
  } else {
    lines.push(...formatSingleRouteStageLines(res, "###"));
  }
  if (isRecord(res.applyResult)) {
    const ar = res.applyResult;
    const applied = ar.applied === true;
    const updated = readNumberOr(ar, "updatedSpecCount", 0);
    const added = readNumberOr(ar, "addedSpecCount", 0);
    lines.push(
      `- Apply (${applied ? "COMMITTED" : "DRY-RUN"}): updatedSpecs=${updated}, addedSpecs=${added}, activeSpec=#${readNumberOr(ar, "activeSpecIndex", 1)}`,
    );
  }
  return lines.join("\n");
}

function summarizeStageValidationFailure(
  stage: Readonly<Record<string, unknown>>,
  index: number,
  isBatch: boolean,
): string {
  const title = readStringOr(stage, "title");
  const label = isBatch ? `stage #${index + 1}${title ? ` (${title})` : ""}` : "tree route";
  const parts: string[] = [];
  const unknown = readNumArray(stage, "unknownNodeIds");
  if (unknown.length > 0) parts.push(`unknown=[${unknown.slice(0, 10).join(",")}]`);
  const val = isRecord(stage.validation) ? stage.validation : {};
  const dropped = readNumArray(val, "droppedIfLoaded");
  if (dropped.length > 0) parts.push(`droppedIfLoaded=[${dropped.slice(0, 10).join(",")}]`);
  const conflicts = Array.isArray(stage.conflicts) ? stage.conflicts.length : 0;
  if (conflicts > 0) parts.push(`conflicts=${conflicts}`);
  const ineligible = Array.isArray(stage.ineligible) ? stage.ineligible.length : 0;
  if (ineligible > 0) parts.push(`ineligible=${ineligible}`);
  const overCap = Array.isArray(stage.overCap) ? stage.overCap.length : 0;
  if (overCap > 0) parts.push(`overCap=${overCap}`);
  return `${label}: ${parts.length > 0 ? parts.join(", ") : "validation failed"}`;
}

export function formatTreeRouteValidationFailureMessage(
  out: Readonly<Record<string, unknown>>,
): string {
  if (Array.isArray(out.stages)) {
    const failed: string[] = [];
    for (let i = 0; i < out.stages.length; i += 1) {
      const st = out.stages[i];
      if (isRecord(st) && st.ok !== true) {
        failed.push(summarizeStageValidationFailure(st, i, true));
      }
    }
    return `Tree route --validate failed (${failed.length}/${out.stages.length} stage(s)): ${failed.join("; ")}.`;
  }
  return `Tree route --validate failed (${summarizeStageValidationFailure(out, 0, false)}).`;
}
