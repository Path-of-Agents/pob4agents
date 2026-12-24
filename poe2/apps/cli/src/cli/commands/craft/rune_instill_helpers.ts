// SPDX-License-Identifier: GPL-3.0-only
import { AppError, isRecord, isUnknownArray, readNumberOr, readStringOr } from "@pob4agents/core";
import type { DaemonRpcParams } from "@pob4agents/schema";
import { callDaemon, readDaemonState, readSlotRecoveryFile } from "../../../daemon/index.js";
import { isZhDisplayLang, pickLocalizedField } from "../../display_lang.js";
import type { CliCommandContext } from "../../types.js";
import { isNoBuildError } from "../live_build.js";

function formatSigned(val: number, decimals: number): string {
  return `${val >= 0 ? "+" : ""}${val.toFixed(decimals)}`;
}

function formatCandidateMetrics(row: Readonly<Record<string, unknown>>): string {
  const gain = readNumberOr(row, "gain", 0);
  const gainPct = readNumberOr(row, "gainPct", 0);
  const cost = readNumberOr(row, "costEx", 0);
  const deltaEhp =
    typeof row.deltaEhp === "number" && Number.isFinite(row.deltaEhp) ? row.deltaEhp : null;
  const deltaEhpPct =
    typeof row.deltaEhpPct === "number" && Number.isFinite(row.deltaEhpPct)
      ? row.deltaEhpPct
      : null;
  const ehpPart =
    deltaEhp !== null &&
    (Math.abs(deltaEhp) >= 0.5 || (deltaEhpPct !== null && Math.abs(deltaEhpPct) >= 0.05))
      ? ` | dEHP=${formatSigned(deltaEhp, 0)}${deltaEhpPct !== null ? ` (${formatSigned(deltaEhpPct, 1)}%)` : ""}`
      : "";
  return `gain=${formatSigned(gain, 2)} (${formatSigned(gainPct, 2)}%)${ehpPart} | cost=${cost.toFixed(1)} Ex`;
}

export function formatParetoMarkdown(data: Readonly<Record<string, unknown>>, lang = "en"): string {
  const mode = readStringOr(data, "evalMode", "offline_heuristic");
  const kind = readStringOr(data, "kind", "rune");
  const metric = readStringOr(data, "metric", "CombinedDPS");
  const metricAutoSelected = data.metricAutoSelected === true;
  const defaultMetricReason = readStringOr(data, "defaultMetricReason");
  const hypothetical = data.hypothetical === true;
  const evaluated = readNumberOr(data, "evaluatedCount", 0);
  const slot = readStringOr(data, "slot");
  const zhKeys = ["nameZh", "zhCn"] as const;
  const hypTag = hypothetical ? " [hypothetical]" : "";
  const metricTag = metricAutoSelected ? `${metric} (default)` : metric;
  const lines = [
    `### PoE2 Pareto Ranking${hypTag} (${kind} | mode=${mode}${slot ? ` | slot=${slot}` : ""} | metric=${metricTag} | evaluated=${evaluated})`,
  ];
  const warnings: readonly unknown[] = isUnknownArray(data.warnings) ? data.warnings : [];
  const hypWarning = warnings.find(
    (w): w is string => typeof w === "string" && w.trim().startsWith("[hypothetical]"),
  );
  if (hypothetical) {
    lines.push(
      `- ${hypWarning !== undefined ? hypWarning.trim() : "[hypothetical] Current equipped Amulet is corrupted/immutable; ranking below is hypothetical for a replacement amulet."}`,
    );
  }
  if (metricAutoSelected) {
    const reasonSuffix = defaultMetricReason ? ` for ${defaultMetricReason}` : " for armour slot";
    lines.push(
      `- [Default Metric] Auto-selected \`${metric}\`${reasonSuffix} (pass \`--metric CombinedDPS\` to rank by DPS).`,
    );
  }
  const currentAnoint = pickLocalizedField(data, ["currentAnointZh"], ["currentAnoint"], lang);
  if (currentAnoint.length > 0) {
    const status = readStringOr(data, "currentAnointStatus");
    const note =
      status === "optimal"
        ? "当前涂灌已最优或无正向净提升，以下均为相对替换当前涂灌的净变化"
        : "以下 gain/dEHP 均为相对替换当前涂灌的真实净变化";
    lines.push(`- [Current Anoint] ${currentAnoint} (${note})`);
  }
  if (typeof data.targetSocketIndex === "number" && Number.isFinite(data.targetSocketIndex)) {
    const idx = Math.trunc(data.targetSocketIndex);
    const filledOpen = data.filledOpenSocket === true;
    const replaced = readStringOr(data, "replacedRune").trim();
    const action = filledOpen
      ? "open socket"
      : replaced.length > 0
        ? `replacing ${replaced}`
        : "replacing existing augment";
    lines.push(`- [Target Socket] #${idx + 1} (index=${idx}, ${action})`);
  }
  const lockedSockets: readonly unknown[] = isUnknownArray(data.lockedSockets)
    ? data.lockedSockets
    : [];
  if (lockedSockets.length > 0) {
    const lockedNames = lockedSockets.filter((s): s is string => typeof s === "string");
    const replaceable =
      typeof data.replaceableSocketCount === "number" ? data.replaceableSocketCount : 0;
    lines.push(
      `- [Socket Bound] Locked (${lockedNames.length}, isSocketBound — cannot overwrite): ${lockedNames.join(", ")} | Replaceable sockets: ${replaceable}`,
    );
  }
  const bis = isRecord(data.bisAnchor) ? data.bisAnchor : null;
  if (bis !== null) {
    const bisLabel = isZhDisplayLang(lang)
      ? pickLocalizedField(bis, zhKeys, ["name"], lang)
      : `${readStringOr(bis, "name")} (${readStringOr(bis, "zhCn")})`;
    lines.push(`- [BiS Anchor] ${bisLabel} | ${formatCandidateMetrics(bis)}`);
  }
  const champ = isRecord(data.budgetChampion) ? data.budgetChampion : null;
  if (champ !== null) {
    const champLabel = isZhDisplayLang(lang)
      ? pickLocalizedField(champ, zhKeys, ["name"], lang)
      : `${readStringOr(champ, "name")} (${readStringOr(champ, "zhCn")})`;
    lines.push(
      `- [Budget Pareto] ${champLabel} | ${readNumberOr(champ, "pctOfBis").toFixed(1)}% BiS | ${formatCandidateMetrics(champ)}`,
    );
  }
  const frontier: readonly unknown[] = isUnknownArray(data.paretoFrontier)
    ? data.paretoFrontier
    : [];
  const displayRows =
    frontier.length > 0
      ? frontier.slice(0, 12)
      : isUnknownArray(data.topCandidates)
        ? data.topCandidates.slice(0, 5)
        : [];
  for (const row of displayRows) {
    if (!isRecord(row)) continue;
    const rowName = pickLocalizedField(row, zhKeys, ["name"], lang);
    lines.push(
      `- ${rowName}: ${formatCandidateMetrics(row)} (${readNumberOr(row, "pctOfBis").toFixed(1)}% BiS)`,
    );
  }
  for (const w of warnings) {
    if (typeof w === "string" && w.length > 0) {
      if (hypothetical && w.trim().startsWith("[hypothetical]")) {
        continue;
      }
      lines.push(`- [warning] ${w}`);
    }
  }
  return lines.join("\n");
}

export async function tryLiveRuneInstillRpc<A extends "rune_rank" | "rank_instill">(
  ctx: CliCommandContext,
  action: A,
  params: DaemonRpcParams<A>,
  opts: {
    readonly target: string;
    readonly propagateNoBuild?: boolean;
    readonly allowAutoStart?: boolean;
  },
): Promise<{ readonly data: Record<string, unknown> | null; readonly note: string | null }> {
  if (ctx.flags.offline) {
    return {
      data: null,
      note: "[live-eval-degraded] Offline mode enabled; fell back to offline heuristic ranking.",
    };
  }
  const hasState = readDaemonState(ctx.runtimeDir) !== null;
  const recovery = readSlotRecoveryFile(ctx.runtimeDir);
  const hasRecoverableTarget = Object.hasOwn(recovery, opts.target);
  const shouldAutoStart = opts.allowAutoStart === true || hasRecoverableTarget;
  if (!hasState && !shouldAutoStart) {
    return {
      data: null,
      note: "[live-eval-degraded] No running PoB2 daemon found; fell back to offline heuristic ranking.",
    };
  }
  try {
    const data = await callDaemon(action, params, {
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      platform: ctx.options.platform,
      autoStart: shouldAutoStart,
      timeoutMs: 90_000,
    });
    return { data, note: null };
  } catch (err) {
    if (
      err instanceof AppError &&
      (err.category === "CrossGameBlock" || err.code === "RED_TEXT_GATE_REQUIRED")
    ) {
      throw err;
    }
    if (opts.propagateNoBuild === true && isNoBuildError(err)) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      data: null,
      note: `[live-eval-degraded] Live daemon slot unavailable (${msg}); fell back to offline heuristic ranking.`,
    };
  }
}
