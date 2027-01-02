// SPDX-License-Identifier: GPL-3.0-only
import {
  isRecord,
  isUnknownArray,
  readNumberOr,
  readOptionalNumber,
  readStringArray,
  readStringOr,
} from "@pob4agents/core";
import { MAX_WEAPON_SET_POINTS } from "@pob4agents/schema";
import { pickLocalizedField } from "../../display_lang.js";
import { formatTreeWarningLines } from "./tree_format.js";

const MAX_JEWEL_RADAR_MD_ROWS = 12;
const MAX_WEAPON_SET_MD_ROWS = 20;

export function escapeMarkdownCell(raw: string): string {
  return raw.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/\r?\n/g, " ").trim();
}

function fmtSigned(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Number(value.toFixed(decimals)).toString();
  return value > 0 ? `+${rounded}` : rounded;
}

function formatJewelRadarCandidateRow(
  cand: Readonly<Record<string, unknown>>,
  idx: number,
  lang: string,
): string {
  const rank = Math.trunc(readOptionalNumber(cand, "rank") ?? idx + 1);
  const family = readStringOr(cand, "jewelFamily", "Jewel");
  const radiusTier = readStringOr(cand, "radiusTier").trim();
  const familyCell = escapeMarkdownCell(
    radiusTier.length > 0 ? `${family} (${radiusTier})` : family,
  );

  const socketId = readOptionalNumber(cand, "socketNodeId");
  const anchor = pickLocalizedField(cand, ["anchorNameZh"], ["anchorName"], lang);
  let targetCell = "-";
  if (socketId !== undefined && anchor.length > 0) {
    targetCell = `#${Math.trunc(socketId)} (${anchor})`;
  } else if (socketId !== undefined) {
    targetCell = `#${Math.trunc(socketId)}`;
  } else if (anchor.length > 0) {
    targetCell = anchor;
  }

  const allocated = cand.allocated === true;
  const occupied = cand.occupied === true;
  const equippedJewelName = readStringOr(cand, "equippedJewelName").trim();
  const pathCost = readOptionalNumber(cand, "pathCost");
  const hops = readOptionalNumber(cand, "pathHopsFromStart");
  let statusCell = "-";
  if (allocated && occupied) {
    statusCell =
      equippedJewelName.length > 0
        ? `occupied: ${equippedJewelName} [OVERWRITE]`
        : "allocated (occupied) [OVERWRITE]";
  } else if (allocated) {
    statusCell = "allocated (0 pts)";
  } else if (pathCost !== undefined) {
    const pts = Math.trunc(pathCost);
    statusCell = `unallocated (${pts} pt${pts === 1 ? "" : "s"})`;
  } else if (hops !== undefined) {
    statusCell = `${Math.trunc(hops)} hops`;
  } else if (socketId === null || socketId === undefined) {
    statusCell = "global";
  } else {
    statusCell = "unallocated";
  }

  const allocInRad = Math.trunc(readNumberOr(cand, "allocatedInRadiusCount", 0));
  const affected = Math.trunc(readNumberOr(cand, "affectedNodeCount", 0));
  const unallocNotables = readStringArray(cand, "unallocatedNotablesInRadius");
  const notableSample = unallocNotables.slice(0, 3);
  const moreNotables =
    unallocNotables.length > notableSample.length
      ? ` (+${unallocNotables.length - notableSample.length})`
      : "";
  const hitsPart = affected > 0 || allocInRad > 0 ? `${allocInRad}/${affected}` : "-";
  const notablePart =
    notableSample.length > 0 ? `; ${notableSample.join(", ")}${moreNotables}` : "";
  const radiusCell = escapeMarkdownCell(`${hitsPart}${notablePart}`);

  const stage2 = cand.evaluatedInStage2 === true;
  const score = readNumberOr(cand, "prefilterScore", 0);
  const dpsPct = readNumberOr(cand, "deltaDpsPct", 0);
  const ehpPct = readNumberOr(cand, "deltaEhpPct", 0);
  const perfCell = stage2
    ? `DPS ${fmtSigned(dpsPct)}% / EHP ${fmtSigned(ehpPct)}% (score ${score.toFixed(1)})`
    : `score ${score.toFixed(1)} (Stage 1)`;

  return `| ${rank} | ${familyCell} | ${escapeMarkdownCell(targetCell)} | ${escapeMarkdownCell(statusCell)} | ${radiusCell} | ${escapeMarkdownCell(perfCell)} |`;
}

export function formatTreeJewelRadarMarkdown(
  res: Readonly<Record<string, unknown>>,
  lang = "en",
  options: { readonly full?: boolean | undefined } = {},
): string[] {
  const full = options.full === true;
  const cands = isUnknownArray(res.candidates)
    ? res.candidates.filter((c): c is Record<string, unknown> => isRecord(c))
    : [];
  const hotspots = isUnknownArray(res.overlapHotspots)
    ? res.overlapHotspots.filter((h): h is Record<string, unknown> => isRecord(h))
    : [];
  const hotspotSummary = hotspots
    .map((h) => {
      const socks = isUnknownArray(h.socketNodeIds) ? h.socketNodeIds.join("+") : "";
      return `${readNumberOr(h, "overlapCount", 0)}x[${socks}](notables=${readNumberOr(h, "allocatedNotableCount", 0)})`;
    })
    .join("; ");

  const totalSockets = readNumberOr(res, "discoveredSocketCount", 0);
  const radiusEligible = readOptionalNumber(res, "radiusEligibleSocketCount");
  const socketBadge =
    radiusEligible !== undefined && radiusEligible !== totalSockets
      ? `sockets=${totalSockets}, radius-eligible=${Math.trunc(radiusEligible)}`
      : `sockets=${totalSockets}`;
  const lines = [
    `### PoE2 Dynamic Special Jewel Radar (${socketBadge}, source=${readStringOr(res, "topologySource", "bridge_runtime")})`,
    `- Candidates: ${cands.length} (Stage 2 evaluated: ${readNumberOr(res, "stage2EvaluatedCount", 0)})`,
    ...(hotspotSummary.length > 0
      ? [`- Overlap hotspots (Top ${hotspots.length}): ${hotspotSummary}`]
      : []),
    `- ${readStringOr(res, "r01Disclosure", "")}`,
  ];

  if (cands.length === 0) {
    lines.push("- (no matching special jewel candidates discovered)");
  } else {
    const shown = full ? cands : cands.slice(0, MAX_JEWEL_RADAR_MD_ROWS);
    lines.push(
      "",
      "| # | Family | Socket / Anchor | Status / Pts | Radius Hits (Notables) | DPS / EHP / Score |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (let i = 0; i < shown.length; i += 1) {
      const cand = shown[i];
      if (cand !== undefined) {
        lines.push(formatJewelRadarCandidateRow(cand, i, lang));
      }
    }
    if (cands.length > shown.length) {
      lines.push(
        `- ... and ${cands.length - shown.length} more candidate(s) (showing Top ${shown.length} of ${cands.length}; use \`--full\`, \`--json\`, or \`--fields\` for full list).`,
      );
    }
  }

  for (const w of formatTreeWarningLines(res)) {
    lines.push(w);
  }
  return lines;
}

export function formatTreeWeaponSetMarkdown(
  res: Readonly<Record<string, unknown>>,
  lang = "en",
): string {
  const maxPts = Math.trunc(readNumberOr(res, "maxWeaponSetPoints", MAX_WEAPON_SET_POINTS));
  const rawSetCount = readOptionalNumber(res, "weaponSetCount");
  const wsArray = isUnknownArray(res.weaponSets)
    ? res.weaponSets.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  const hasWs3 =
    rawSetCount === 3 ||
    wsArray.length >= 3 ||
    readOptionalNumber(res, "ws3PointsUsed") !== undefined ||
    isUnknownArray(res.ws3NodeIds);
  const setCount = hasWs3 ? 3 : 2;
  const setLabel = setCount === 3 ? "WS1/WS2/WS3" : "WS1/WS2";
  const metric = readStringOr(res, "metric").trim();
  const metricPart = metric.length > 0 ? `, metric=${metric}` : "";

  const lines = [`### PoE2 ${setLabel} ${maxPts}-pt Plan${metricPart}`];

  const budgetParts: string[] = [];
  if (wsArray.length >= 2) {
    for (const ws of wsArray) {
      const idx = Math.trunc(readNumberOr(ws, "set", 0));
      const used = Math.trunc(readNumberOr(ws, "used", 0));
      const cap = Math.trunc(readNumberOr(ws, "max", maxPts));
      const gain = readOptionalNumber(ws, "totalGain");
      const role = escapeMarkdownCell(readStringOr(ws, "role"));
      const gainStr = gain !== undefined ? `, gain=${fmtSigned(gain)}` : "";
      const roleStr = role.length > 0 ? ` [${role}]` : "";
      budgetParts.push(`WS${idx} ${used}/${cap}${gainStr}${roleStr}`);
    }
  } else {
    budgetParts.push(
      `WS1 ${Math.trunc(readNumberOr(res, "ws1PointsUsed", 0))}/${maxPts}`,
      `WS2 ${Math.trunc(readNumberOr(res, "ws2PointsUsed", 0))}/${maxPts}`,
    );
    if (setCount === 3) {
      budgetParts.push(`WS3 ${Math.trunc(readNumberOr(res, "ws3PointsUsed", 0))}/${maxPts}`);
    }
  }
  const respecGold = Math.trunc(readNumberOr(res, "respecGoldCost", 0));
  lines.push(`- Budget: ${budgetParts.join(" | ")} | respec=${respecGold} Gold`);

  const assignments = isUnknownArray(res.assignments)
    ? res.assignments.filter((a): a is Record<string, unknown> => isRecord(a))
    : [];

  if (assignments.length > 0) {
    const shown = assignments.slice(0, MAX_WEAPON_SET_MD_ROWS);
    lines.push(
      "",
      "| Set | Node | ID | Pts | Gain | Reason |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const a of shown) {
      const ws = Math.trunc(readNumberOr(a, "weaponSet", 1));
      const nid = Math.trunc(readNumberOr(a, "nodeId", 0));
      const name = pickLocalizedField(a, ["nameZh"], ["name"], lang, `Node_${nid}`);
      const pts = Math.trunc(readNumberOr(a, "pointsCost", 1));
      const gain = readNumberOr(a, "metricGain", 0);
      const dpsPct = readOptionalNumber(a, "dpsPct");
      const ehpPct = readOptionalNumber(a, "ehpPct");
      const gainCell =
        dpsPct !== undefined && ehpPct !== undefined
          ? `DPS ${fmtSigned(dpsPct)}% / EHP ${fmtSigned(ehpPct)}%`
          : `${fmtSigned(gain)} ${readStringOr(a, "metricName", metric || "score")}`;
      const reason = readStringOr(a, "reason", "-");
      lines.push(
        `| WS${ws} | ${escapeMarkdownCell(name)} | #${nid} | ${pts} | ${escapeMarkdownCell(gainCell)} | ${escapeMarkdownCell(reason)} |`,
      );
    }
    if (assignments.length > shown.length) {
      lines.push(
        `- ... and ${assignments.length - shown.length} more assigned node(s) (use \`--json\` for full list).`,
      );
    }
  } else {
    const fallbackSets: Array<readonly [number, readonly number[]]> = [
      [
        1,
        isUnknownArray(res.ws1NodeIds)
          ? res.ws1NodeIds.filter((n): n is number => typeof n === "number")
          : [],
      ],
      [
        2,
        isUnknownArray(res.ws2NodeIds)
          ? res.ws2NodeIds.filter((n): n is number => typeof n === "number")
          : [],
      ],
      ...(setCount === 3
        ? [
            [
              3,
              isUnknownArray(res.ws3NodeIds)
                ? res.ws3NodeIds.filter((n): n is number => typeof n === "number")
                : [],
            ] as const,
          ]
        : []),
    ];
    const hasAnyNode = fallbackSets.some(([, ids]) => ids.length > 0);
    if (!hasAnyNode) {
      lines.push("- (no eligible weapon-set passive candidates allocated within current budget)");
    } else {
      for (const [ws, ids] of fallbackSets) {
        if (ids.length > 0) {
          lines.push(`- WS${ws} nodes (${ids.length}): [${ids.join(", ")}]`);
        }
      }
    }
  }

  for (const w of formatTreeWarningLines(res)) {
    lines.push(w);
  }
  return lines.join("\n");
}
