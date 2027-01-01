// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, isRecord } from "@pob4agents/core";
import {
  buildOfflineSpiritPackOptions,
  type FixGapsReport,
  isUnknownArray,
  type SpiritCompatibilityContext,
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
import { registerCommandFromSpec } from "../command_specs.js";
import {
  extractOfflineFixGapsFromXml,
  loadOfflineBuildInput,
  pickOptionalSummaryNum,
  pickSummaryNum,
  statSnapshotFromBuildSummary,
} from "./rebalance_xml.js";

function spiritCompatContextFromBuildSummary(
  raw: unknown,
  snap: StatSnapshot,
): SpiritCompatibilityContext {
  const root = isRecord(raw) && isRecord(raw.summary) ? raw.summary : isRecord(raw) ? raw : {};
  const build = isRecord(root.build) ? root.build : undefined;
  const def = isRecord(root.defence) ? root.defence : undefined;
  const core = isRecord(root.coreStats)
    ? root.coreStats
    : isRecord(root.stats)
      ? root.stats
      : undefined;
  const mergedDef: Record<string, unknown> = { ...(core ?? {}), ...(def ?? {}) };

  const className =
    typeof root.className === "string" && root.className.trim().length > 0
      ? root.className.trim()
      : typeof build?.className === "string" && build.className.trim().length > 0
        ? build.className.trim()
        : undefined;
  const ascendancy = snap.ascendancy.trim().length > 0 ? snap.ascendancy.trim() : undefined;
  const life = pickOptionalSummaryNum(root, mergedDef, ["life", "Life"]);
  const mana = pickOptionalSummaryNum(root, mergedDef, ["mana", "Mana"]);
  const energyShield = pickOptionalSummaryNum(root, mergedDef, [
    "energyShield",
    "EnergyShield",
    "es",
  ]);
  const evasion = pickOptionalSummaryNum(root, mergedDef, ["evasion", "Evasion"]);
  const armour = pickOptionalSummaryNum(root, mergedDef, ["armour", "Armour"]);
  const hasBloodMagic =
    root.hasBloodMagic === true ||
    mergedDef.hasBloodMagic === true ||
    (mana !== undefined && mana <= 0);
  const isCI =
    root.isCI === true ||
    mergedDef.isCI === true ||
    (life !== undefined && life > 0 && life <= 1 && energyShield !== undefined && energyShield > 0);
  const mainSkillName =
    typeof root.mainSkillName === "string" && root.mainSkillName.trim().length > 0
      ? root.mainSkillName.trim()
      : typeof root.mainSkill === "string" && root.mainSkill.trim().length > 0
        ? root.mainSkill.trim()
        : undefined;
  const mainSkillTags = isUnknownArray(root.mainSkillTags)
    ? root.mainSkillTags.filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    : undefined;

  return {
    ...(className !== undefined ? { className } : {}),
    ...(ascendancy !== undefined ? { ascendancy } : {}),
    ...(life !== undefined ? { life } : {}),
    ...(mana !== undefined ? { mana } : {}),
    ...(energyShield !== undefined ? { energyShield } : {}),
    ...(evasion !== undefined ? { evasion } : {}),
    ...(armour !== undefined ? { armour } : {}),
    hasBloodMagic,
    isCI,
    ...(mainSkillName !== undefined ? { mainSkillName } : {}),
    ...(mainSkillTags !== undefined && mainSkillTags.length > 0 ? { mainSkillTags } : {}),
    ...(typeof root.mainSkillIsAttack === "boolean"
      ? { mainSkillIsAttack: root.mainSkillIsAttack }
      : {}),
    ...(typeof root.mainSkillIsSpell === "boolean"
      ? { mainSkillIsSpell: root.mainSkillIsSpell }
      : {}),
  };
}

function formatFixGapsMarkdown(rep: FixGapsReport): string {
  const after = rep.afterEstimated;
  const isCI = rep.chaosImmune === true || after.chaosImmune === true;
  const chaosTargetLabel = isCI ? "CI (immune)" : `${rep.chaosTarget}%`;
  const chaosResLabel = isCI ? "100% (CI)" : `${after.chaosTotal}`;
  const lines = [
    `### PoE2 5-Stage Fix-Gaps | Policy=\`${rep.policy}\` | HardFloorsMet=${rep.allHardFloorsMet}`,
    `- Cost: ${rep.totalGoldCost} Gold + ${rep.totalExCost.toFixed(2)} Ex | OvercapTarget=+${rep.overcapTarget}% | ChaosTarget=${chaosTargetLabel}`,
    `- After Res: Fire ${after.fireTotal}/${after.fireMax}, Cold ${after.coldTotal}/${after.coldMax}, Lightning ${after.lightningTotal}/${after.lightningMax}, Chaos ${chaosResLabel}`,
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

function resolveFixGapsChaosTarget(strings: ReadonlyMap<string, string>): number {
  const rawChaosTarget = strings.get("--chaos-target");
  const rawChaosFloor = strings.get("--chaos-floor");
  if (rawChaosTarget !== undefined && rawChaosFloor !== undefined) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Use either --chaos-target or --chaos-floor, not both.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return rawChaosFloor !== undefined
    ? (parseIntFlag(rawChaosFloor, "--chaos-floor", {
        min: -60,
        max: 90,
        fallback: 75,
      }) ?? 75)
    : (parseIntFlag(rawChaosTarget, "--chaos-target", {
        min: -60,
        max: 90,
        fallback: 75,
      }) ?? 75);
}

async function handleFixGapsCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--apply"],
      strings: [
        "--build",
        "--build-summary",
        "--target",
        "--overcap",
        "--chaos-target",
        "--chaos-floor",
      ],
    },
    "fix-gaps",
  );

  const overcapTarget =
    parseIntFlag(parsed.strings.get("--overcap"), "--overcap", {
      min: 0,
      max: 100,
      fallback: 20,
    }) ?? 20;
  const chaosTarget = resolveFixGapsChaosTarget(parsed.strings);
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
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const policy =
    typeof res.policy === "string" ? res.policy : "cap_plus_overcap_buffer_no_equalization";
  const met = res.allHardFloorsMet === true;
  const mdLines = [
    `### PoE2 5-Stage Fix-Gaps (slot=\`${target}\`) | Policy=\`${policy}\` | HardFloorsMet=${met}`,
  ];
  const afterRec = isRecord(res.afterVerified)
    ? res.afterVerified
    : isRecord(res.afterEstimated)
      ? res.afterEstimated
      : undefined;
  if (afterRec !== undefined) {
    const fTot = pickSummaryNum(afterRec, undefined, ["fireTotal"], 0);
    const fMax = pickSummaryNum(afterRec, undefined, ["fireMax"], 75);
    const cTot = pickSummaryNum(afterRec, undefined, ["coldTotal"], 0);
    const cMax = pickSummaryNum(afterRec, undefined, ["coldMax"], 75);
    const lTot = pickSummaryNum(afterRec, undefined, ["lightningTotal"], 0);
    const lMax = pickSummaryNum(afterRec, undefined, ["lightningMax"], 75);
    const chTot = pickSummaryNum(afterRec, undefined, ["chaosTotal"], 0);
    const isCI = res.chaosImmune === true || afterRec.chaosImmune === true;
    const effectiveChaosTarget =
      typeof res.chaosTarget === "number" ? res.chaosTarget : chaosTarget;
    const chaosResText = isCI ? "100% (CI)" : String(chTot);
    const chaosTargetText = isCI ? "CI (immune)" : `${effectiveChaosTarget}%`;
    mdLines.push(
      `- After Res: Fire ${fTot}/${fMax}, Cold ${cTot}/${cMax}, Lightning ${lTot}/${lMax}, Chaos ${chaosResText} (OvercapTarget=+${overcapTarget}%, ChaosTarget=${chaosTargetText})`,
      `- After Attrs: Str ${pickSummaryNum(afterRec, undefined, ["strVal"], 0)}/${pickSummaryNum(afterRec, undefined, ["reqStr"], 0)}, Dex ${pickSummaryNum(afterRec, undefined, ["dexVal"], 0)}/${pickSummaryNum(afterRec, undefined, ["reqDex"], 0)}, Int ${pickSummaryNum(afterRec, undefined, ["intVal"], 0)}/${pickSummaryNum(afterRec, undefined, ["reqInt"], 0)}`,
    );
  }
  const s5 = isRecord(res.stage5) ? res.stage5 : undefined;
  if (s5 !== undefined) {
    const reason = typeof s5.reason === "string" ? s5.reason : "";
    mdLines.push(
      `- Stage 5 Fallback Needed: ${String(s5.needed === true)}${reason ? ` (${reason})` : ""}`,
    );
  }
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

  if (parsed.booleans.has("--apply")) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "'pob2 spirit' is read-only and does not support '--apply'.",
      { exitCode: EXIT_CODES.INVALID_ARGS, hint: "Omit '--apply' to view the Spirit plan." },
    );
  }

  const budget = parseIntFlag(parsed.strings.get("--budget"), "--budget", { min: 1, max: 10_000 });
  const metric = parsed.strings.get("--metric") ?? "CombinedDPS";
  const fullRepack = parsed.booleans.get("--full-repack") === true;
  const buildSummaryRaw = parsed.strings.get("--build-summary");

  if (budget !== undefined) {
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
    const rawDoc = parseJsonOrFile(buildSummaryRaw, ctx.cwd);
    const snap = statSnapshotFromBuildSummary(rawDoc);
    const catalog = loadRuneInstillCatalog({
      assetsDir: ctx.options.assetsDir,
      cwd: ctx.cwd,
      env: ctx.env,
    });
    const deficit = spiritDeficit(snap);
    const spiritCtx = spiritCompatContextFromBuildSummary(rawDoc, snap);
    const options = buildOfflineSpiritPackOptions(catalog.spiritSupports, metric, spiritCtx);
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
    { target, metric, apply: false, full_repack: fullRepack },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    formatLiveSpiritMarkdown(target, res, resolveDisplayLang(ctx)),
  );
}

export function registerRebalanceCommands(registry: CliCommandRegistry): void {
  registerCommandFromSpec(registry, "fix-gaps", handleFixGapsCommand);
  registerCommandFromSpec(registry, "spirit", handleSpiritCommand);
}
