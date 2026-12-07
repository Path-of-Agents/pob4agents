// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, isRecord } from "@pob4agents/core";
import {
  buildOfflineSpiritPackOptions,
  type FixGapsReport,
  isUnknownArray,
  type SpiritKnapsackPlan,
  type StatSnapshot,
  solveFixGaps,
  solveSpiritPlan,
  spiritDeficit,
} from "@pob4agents/solvers";
import { loadRuneInstillCatalog, parseJsonOrFile } from "../../../assets/data_loader.js";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { pickLocalizedField, resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { extractOfflineFixGapsFromXml, loadOfflineBuildInput } from "./rebalance_xml.js";

function pickNum(
  root: Readonly<Record<string, unknown>>,
  nested: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
  fallback: number,
): number {
  for (const key of keys) {
    const a = root[key];
    if (typeof a === "number" && Number.isFinite(a)) {
      return a;
    }
    if (nested !== undefined) {
      const b = nested[key];
      if (typeof b === "number" && Number.isFinite(b)) {
        return b;
      }
    }
  }
  return fallback;
}

function statSnapshotFromBuildSummary(raw: unknown): StatSnapshot {
  if (!isRecord(raw)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Build summary JSON must be an object.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const build = isRecord(raw.build) ? raw.build : undefined;
  const def = isRecord(raw.defence) ? raw.defence : undefined;
  const off = isRecord(raw.offence) ? raw.offence : undefined;
  const core = isRecord(raw.coreStats)
    ? raw.coreStats
    : isRecord(raw.stats)
      ? raw.stats
      : undefined;
  const mergedDef: Record<string, unknown> = { ...(core ?? {}), ...(def ?? {}) };

  const fireMax = pickNum(raw, mergedDef, ["fireMax", "FireResistMax"], 75);
  const coldMax = pickNum(raw, mergedDef, ["coldMax", "ColdResistMax"], 75);
  const lightningMax = pickNum(raw, mergedDef, ["lightningMax", "LightningResistMax"], 75);
  const chaosMax = pickNum(raw, mergedDef, ["chaosMax", "ChaosResistMax"], 75);

  const fireRes = pickNum(raw, mergedDef, ["fireTotal", "FireResistTotal", "FireResist"], 75);
  const fireOvercap = pickNum(raw, mergedDef, ["FireResistOverCap", "FireOvercap"], 0);
  const coldRes = pickNum(raw, mergedDef, ["coldTotal", "ColdResistTotal", "ColdResist"], 75);
  const coldOvercap = pickNum(raw, mergedDef, ["ColdResistOverCap", "ColdOvercap"], 0);
  const lightRes = pickNum(
    raw,
    mergedDef,
    ["lightningTotal", "LightningResistTotal", "LightningResist"],
    75,
  );
  const lightOvercap = pickNum(raw, mergedDef, ["LightningResistOverCap", "LightningOvercap"], 0);

  const hasFireTotal = raw.fireTotal !== undefined || mergedDef.FireResistTotal !== undefined;
  const hasColdTotal = raw.coldTotal !== undefined || mergedDef.ColdResistTotal !== undefined;
  const hasLightTotal =
    raw.lightningTotal !== undefined || mergedDef.LightningResistTotal !== undefined;

  const fireTotal = hasFireTotal ? fireRes : fireRes + Math.max(0, fireOvercap);
  const coldTotal = hasColdTotal ? coldRes : coldRes + Math.max(0, coldOvercap);
  const lightningTotal = hasLightTotal ? lightRes : lightRes + Math.max(0, lightOvercap);
  const chaosTotal = pickNum(raw, mergedDef, ["chaosTotal", "ChaosResistTotal", "ChaosResist"], 0);

  const spiritTotal = pickNum(raw, mergedDef, ["spiritTotal", "Spirit", "spirit"], 100);
  const spiritReserved = pickNum(raw, mergedDef, ["spiritReserved", "SpiritReserved"], 0);
  const spiritUnreserved = pickNum(
    raw,
    mergedDef,
    ["spiritUnreserved", "SpiritUnreserved"],
    spiritTotal - spiritReserved,
  );

  const level = pickNum(raw, build, ["level"], 90);
  const ascendancy =
    (typeof raw.ascendancy === "string"
      ? raw.ascendancy
      : typeof build?.ascendClassName === "string"
        ? build.ascendClassName
        : "") ?? "";

  return {
    level,
    ascendancy,
    strVal: pickNum(raw, mergedDef, ["strVal", "Str"], 100),
    reqStr: pickNum(raw, mergedDef, ["reqStr", "ReqStr"], 0),
    dexVal: pickNum(raw, mergedDef, ["dexVal", "Dex"], 100),
    reqDex: pickNum(raw, mergedDef, ["reqDex", "ReqDex"], 0),
    intVal: pickNum(raw, mergedDef, ["intVal", "Int"], 100),
    reqInt: pickNum(raw, mergedDef, ["reqInt", "ReqInt"], 0),
    fireTotal,
    fireMax,
    coldTotal,
    coldMax,
    lightningTotal,
    lightningMax,
    chaosTotal,
    chaosMax,
    spiritTotal,
    spiritReserved,
    spiritUnreserved,
    combinedDps: pickNum(raw, off, ["combinedDps", "primaryDps", "CombinedDPS"], 0),
    totalEhp: pickNum(raw, mergedDef, ["totalEhp", "TotalEHP"], 0),
    giantsBlood: raw.giantsBlood === true,
    ws2ReqStr: pickNum(raw, mergedDef, ["ws2ReqStr"], 0),
    ws2ReqDex: pickNum(raw, mergedDef, ["ws2ReqDex"], 0),
    ws2ReqInt: pickNum(raw, mergedDef, ["ws2ReqInt"], 0),
    ws2StrVal: typeof raw.ws2StrVal === "number" ? raw.ws2StrVal : null,
    ws2DexVal: typeof raw.ws2DexVal === "number" ? raw.ws2DexVal : null,
    ws2IntVal: typeof raw.ws2IntVal === "number" ? raw.ws2IntVal : null,
  };
}

function formatFixGapsMarkdown(rep: FixGapsReport): string {
  const after = rep.afterEstimated;
  const lines = [
    `### PoE2 5-Stage Fix-Gaps | Policy=\`${rep.policy}\` | HardFloorsMet=${rep.allHardFloorsMet}`,
    `- Cost: ${rep.totalGoldCost} Gold + ${rep.totalExCost.toFixed(2)} Ex | OvercapTarget=+${rep.overcapTarget}% | ChaosTarget=${rep.chaosTarget}%`,
    `- After Res: Fire ${after.fireTotal}/${after.fireMax}, Cold ${after.coldTotal}/${after.coldMax}, Lightning ${after.lightningTotal}/${after.lightningMax}, Chaos ${after.chaosTotal}`,
    `- After Attrs: Str ${after.strVal}/${after.reqStr}, Dex ${after.dexVal}/${after.reqDex}, Int ${after.intVal}/${after.reqInt}`,
    `- Stage 5 Fallback Needed: ${rep.stage5.needed} (${rep.stage5.reason})`,
  ];
  return lines.join("\n");
}

function formatSpiritMarkdown(plan: SpiritKnapsackPlan): string {
  const lines = [
    `### PoE2 Spirit Knapsack (${plan.mode}) | target=${plan.targetSpirit} | achieved=${plan.achievedSpirit} | remaining=${plan.remainingDeficit}`,
  ];
  for (const item of plan.selected) {
    lines.push(
      `- ${item.label} (dDPS=${item.deltaDps >= 0 ? "+" : ""}${item.deltaDps.toFixed(1)}, dEHP=${item.deltaEhp >= 0 ? "+" : ""}${item.deltaEhp.toFixed(1)})`,
    );
  }
  return lines.join("\n");
}

async function handleFixGapsCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--apply"],
      strings: ["--build", "--build-summary", "--target", "--overcap", "--chaos-target"],
    },
    "fix-gaps",
  );

  const overcapTarget =
    parseIntFlag(parsed.strings.get("--overcap"), "--overcap", {
      min: 0,
      max: 100,
      fallback: 20,
    }) ?? 20;
  const chaosTarget =
    parseIntFlag(parsed.strings.get("--chaos-target"), "--chaos-target", {
      min: -60,
      max: 90,
      fallback: 0,
    }) ?? 0;
  const applyFlag = parsed.booleans.get("--apply") === true;
  const buildFlagRaw = parsed.strings.get("--build");
  const buildSummaryRaw = parsed.strings.get("--build-summary");

  if (buildFlagRaw !== undefined && buildSummaryRaw !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Use either --build or --build-summary, not both.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  if (buildFlagRaw !== undefined) {
    if (applyFlag) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "`--apply` commits edits to the running daemon slot and cannot be combined with offline `--build`.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const loaded = loadOfflineBuildInput(buildFlagRaw, ctx.cwd);
    const catalog = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    if (loaded.kind === "json") {
      const rawDoc: unknown = JSON.parse(loaded.rawText);
      const snap = statSnapshotFromBuildSummary(rawDoc);
      const report = solveFixGaps({
        current: snap,
        bareNet: snap,
        slots: [],
        attrNodes: [],
        catalog,
        overcapTarget,
        chaosTarget,
      });
      return emitCommandOutput(
        ctx,
        { ...report, evalMode: "offline_summary", sourceLabel: loaded.sourceLabel, applied: false },
        formatFixGapsMarkdown(report),
      );
    }
    const extracted = extractOfflineFixGapsFromXml(loaded.rawText, catalog);
    const report = solveFixGaps({
      current: extracted.snap,
      bareNet: extracted.snap,
      slots: extracted.slots,
      attrNodes: [],
      catalog,
      overcapTarget,
      chaosTarget,
    });
    const warnings = extracted.warning !== null ? [extracted.warning] : [];
    return emitCommandOutput(
      ctx,
      {
        ...report,
        evalMode: "offline_xml",
        baselineSource: extracted.baselineSource,
        sourceLabel: loaded.sourceLabel,
        equippedSlotCount: extracted.slots.length,
        ...(warnings.length > 0 ? { warnings } : {}),
        applied: false,
      },
      formatFixGapsMarkdown(report),
    );
  }

  if (buildSummaryRaw !== undefined) {
    if (applyFlag) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "`--apply` commits edits to the running daemon slot and cannot be combined with offline `--build-summary`.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const rawDoc = parseJsonOrFile(buildSummaryRaw, ctx.cwd);
    const snap = statSnapshotFromBuildSummary(rawDoc);
    const catalog = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    const report = solveFixGaps({
      current: snap,
      bareNet: snap,
      slots: [],
      attrNodes: [],
      catalog,
      overcapTarget,
      chaosTarget,
    });
    return emitCommandOutput(
      ctx,
      { ...report, evalMode: "offline_summary", applied: false },
      formatFixGapsMarkdown(report),
    );
  }

  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const res = await callDaemon(
    "fix_gaps",
    {
      target,
      overcap: overcapTarget,
      chaos_target: chaosTarget,
      apply: applyFlag,
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const policy =
    typeof res.policy === "string" ? res.policy : "cap_plus_overcap_buffer_no_equalization";
  const met = res.allHardFloorsMet === true;
  const mdLines = [
    `### PoE2 5-Stage Fix-Gaps (slot=\`${target}\`) | Policy=\`${policy}\` | HardFloorsMet=${met}`,
  ];
  if (isUnknownArray(res.warnings)) {
    for (const w of res.warnings) {
      if (typeof w === "string" && w.includes("[RED-TEXT-GATE]")) {
        mdLines.push(`> ${w}`);
      }
    }
  }
  return emitCommandOutput(ctx, res, mdLines.join("\n"));
}

function formatLiveSpiritMarkdown(
  target: string,
  res: Readonly<Record<string, unknown>>,
  lang: string,
): string {
  const mode = typeof res.mode === "string" ? res.mode : "pack";
  const targetSp = typeof res.targetSpirit === "number" ? res.targetSpirit : 0;
  const achievedSp = typeof res.achievedSpirit === "number" ? res.achievedSpirit : 0;
  const spTot = typeof res.spiritTotal === "number" ? res.spiritTotal : 0;
  const spRes = typeof res.spiritReserved === "number" ? res.spiritReserved : 0;
  const spUnres = typeof res.spiritUnreserved === "number" ? res.spiritUnreserved : 0;
  const lines = [
    `### PoE2 Spirit Knapsack (slot=\`${target}\`, mode=${mode}) | reserved=${spRes}/${spTot} (${spUnres} unreserved) | target=${targetSp} | achieved=${achievedSp}`,
  ];
  const activeReservations: string[] = [];
  let activeSum = 0;
  if (isUnknownArray(res.currentReservations)) {
    for (const r of res.currentReservations) {
      if (isRecord(r) && typeof r.name === "string" && r.name.length > 0) {
        const gIdx =
          typeof r.groupIndex === "number" && r.groupIndex > 0 ? `#${r.groupIndex} ` : "";
        const slotTag =
          typeof r.sourceSlot === "string" && r.sourceSlot.length > 0 ? ` [${r.sourceSlot}]` : "";
        const supTag = r.isSupport === true ? " [Support]" : "";
        const costNum = typeof r.spiritCost === "number" ? r.spiritCost : 0;
        activeSum += costNum;
        const costText =
          r.noReservation === true && costNum === 0
            ? " (0 Spirit (item-granted, no reservation))"
            : ` (${costNum} Spirit)`;
        const dispName = pickLocalizedField(r, ["nameZh"], ["name"], lang);
        activeReservations.push(`${gIdx}${dispName}${slotTag}${supTag}${costText}`);
      }
    }
  }
  const breakdownDegraded = res.spiritBreakdownSource === "degraded";
  lines.push("#### Current Active Reservations (当前已保留现状)");
  if (activeReservations.length > 0) {
    lines.push(
      `- Active (${activeReservations.length}, sum=${activeSum} Spirit): ${activeReservations.join(", ")}`,
    );
  } else if (breakdownDegraded) {
    lines.push(
      "- Active: (unavailable — engine Spirit breakdown probe degraded; inspect skills manually)",
    );
  } else {
    lines.push("- Active: (none detected)");
  }
  if (isUnknownArray(res.warnings)) {
    for (const w of res.warnings) {
      if (typeof w === "string" && w.trim().length > 0) {
        lines.push(`- Warning: ${w.trim()}`);
      }
    }
  }
  if (isUnknownArray(res.duplicateFreeGroups) && res.duplicateFreeGroups.length > 0) {
    for (const dup of res.duplicateFreeGroups) {
      if (!isRecord(dup) || typeof dup.skillName !== "string") {
        continue;
      }
      const mIdx = typeof dup.manualGroupIndex === "number" ? dup.manualGroupIndex : 0;
      const fIdx = typeof dup.freeGroupIndex === "number" ? dup.freeGroupIndex : 0;
      const fSlot =
        typeof dup.freeSourceSlot === "string" && dup.freeSourceSlot.length > 0
          ? ` [${dup.freeSourceSlot}]`
          : "";
      const recov = typeof dup.recoverableSpirit === "number" ? dup.recoverableSpirit : 0;
      const after = typeof dup.unreservedAfterDedup === "number" ? dup.unreservedAfterDedup : 0;
      const afterText = after >= 0 ? `+${after}` : `${after}`;
      const legalSuffix = after >= 0 ? " — resolves deficit" : "";
      const dupSkillName = pickLocalizedField(dup, ["skillNameZh"], ["skillName"], lang);
      lines.push(
        `- Dedup hint: Group #${mIdx} ${dupSkillName} duplicates item-granted Group #${fIdx} ${dupSkillName}${fSlot} (0 Spirit, no reservation); deleting manual Group #${mIdx} recovers ${recov} Spirit (unreserved: ${spUnres} -> ${afterText} Spirit${legalSuffix}).`,
      );
    }
  }
  if (isUnknownArray(res.missingCampaignSpirit) && res.missingCampaignSpirit.length > 0) {
    const questParts: string[] = [];
    let missingTotal = 0;
    for (const q of res.missingCampaignSpirit) {
      if (!isRecord(q) || typeof q.quest !== "string") {
        continue;
      }
      const gain = typeof q.spiritGain === "number" ? q.spiritGain : 0;
      missingTotal += gain;
      questParts.push(`${q.quest} (+${gain})`);
    }
    if (questParts.length > 0) {
      const originNote =
        res.isWeGameImport === true
          ? "WeGame 导入未导出主线任务奖励；以下主线精魂均为无分支必得项（含分支选择的任务奖励不静默代填）"
          : "以下主线精魂均为无分支必得项（含分支选择的任务奖励不静默代填）";
      lines.push(
        `- Campaign Spirit quests missing (+${missingTotal} Spirit): ${questParts.join(", ")} — ${originNote}.`,
      );
      if (typeof res.missingSpiritCommand === "string" && res.missingSpiritCommand.length > 0) {
        lines.push(`- One-shot fix (补齐无分支主线精魂): \`${res.missingSpiritCommand}\``);
      }
    }
  }
  if (spUnres < 0 && res.ws2Populated === true) {
    lines.push(
      "- Dual weapon set note (ws2Populated=true): PoB2 does not yet toggle generic persistent Spirit skills separately for WS1 vs WS2, so imports often stack both sets' auras into a false-positive negative Spirit balance. Confirm active auras per weapon set with the user before treating this as a hard Spirit overload.",
    );
  } else if (spUnres < 0 && res.ws2TreeConfigured === true) {
    lines.push(
      "- WS2 passive tree note (ws2TreeConfigured=true, ws2Populated=false): WS2 passive tree nodes are allocated, but no Swap weapon or WS2-exclusive skill is equipped; Spirit deficit is NOT downgraded as a dual-weapon-set false positive and remains a true overload.",
    );
  }
  lines.push("#### Solver Recommendations (求解器推荐方案)");
  const recLines: string[] = [];
  if (isUnknownArray(res.selected)) {
    for (const s of res.selected) {
      if (isRecord(s) && typeof s.label === "string") {
        recLines.push(`- Recommended: ${pickLocalizedField(s, ["labelZh"], ["label"], lang)}`);
      }
    }
  }
  if (recLines.length > 0) {
    lines.push(...recLines);
  } else if (breakdownDegraded) {
    lines.push(
      "- Recommended: (none — Spirit breakdown probe degraded; inspect active reservations manually)",
    );
  } else if (mode === "deficit") {
    lines.push("- Recommended: (none — no removable reservations detected in deficit mode)");
  } else {
    lines.push("- Recommended: (none)");
  }
  return lines.join("\n");
}

async function handleSpiritCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--apply", "--full-repack"],
      strings: ["--budget", "--build-summary", "--target", "--metric"],
    },
    "spirit",
  );

  const budget = parseIntFlag(parsed.strings.get("--budget"), "--budget", { min: 1, max: 10_000 });
  const metric = parsed.strings.get("--metric") ?? "CombinedDPS";
  const applyFlag = parsed.booleans.get("--apply") === true;
  const fullRepack = parsed.booleans.get("--full-repack") === true;
  const buildSummaryRaw = parsed.strings.get("--build-summary");

  if (budget !== undefined) {
    if (applyFlag) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "`--apply` cannot be combined with offline `--budget` forward packing.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const catalog = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    const options = buildOfflineSpiritPackOptions(catalog.spiritSupports, metric);
    const plan = solveSpiritPlan({
      mode: "pack",
      targetSpirit: budget,
      options,
    });
    return emitCommandOutput(
      ctx,
      { ...plan, evalMode: "catalog_knapsack", applied: false },
      formatSpiritMarkdown(plan),
    );
  }

  if (buildSummaryRaw !== undefined) {
    if (applyFlag) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "`--apply` cannot be combined with offline `--build-summary`.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const rawDoc = parseJsonOrFile(buildSummaryRaw, ctx.cwd);
    const snap = statSnapshotFromBuildSummary(rawDoc);
    const catalog = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    const deficit = spiritDeficit(snap);
    const options = buildOfflineSpiritPackOptions(catalog.spiritSupports, metric);
    const plan = solveSpiritPlan({
      mode: deficit > 0 ? "rescue" : "pack",
      targetSpirit: deficit > 0 ? deficit : Math.max(0, Math.floor(snap.spiritTotal)),
      options,
    });
    return emitCommandOutput(
      ctx,
      { ...plan, evalMode: "offline_summary", applied: false },
      formatSpiritMarkdown(plan),
    );
  }

  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const res = await callDaemon(
    "spirit",
    { target, metric, apply: applyFlag, full_repack: fullRepack },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    formatLiveSpiritMarkdown(target, res, resolveDisplayLang(ctx)),
  );
}

export function registerRebalanceCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "fix-gaps",
    summary:
      "5-stage zero-buy PoE2 attribute & resistance cap+overcap gap solver (never equalizes resists).",
    usage:
      "[--build <xml|json>] [--build-summary <path|json>] [--target <slot>] [--overcap 20] [--chaos-target 0] [--apply]",
    handler: handleFixGapsCommand,
  });

  registry.register({
    name: "spirit",
    summary:
      "PoE2 discrete Spirit knapsack solver (offline --budget packing, --build-summary, or daemon slot).",
    usage:
      "[--budget <N>] [--build-summary <path|json>] [--target <slot>] [--metric CombinedDPS|TotalEHP] [--full-repack] [--apply]",
    handler: handleSpiritCommand,
  });
}
