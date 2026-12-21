// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import {
  isRecord,
  isTruthyEnv,
  isUnknownArray,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import { normalizePoe2EquipmentSlot, normalizeSquireEquipmentSlot } from "@pob4agents/game-data";
import type { DaemonRpcParams } from "@pob4agents/schema";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { isZhDisplayLang, pickLocalizedField, resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../../types.js";
import { formatAuditMarkdown, formatRedTextBanner } from "./audit_format.js";
import {
  appendReviewBoundaryLine,
  formatItemsMarkdown,
  formatNodePowerMarkdown,
  formatSummaryMarkdown,
  resolveSkillGroupLabel,
} from "./inspect_format.js";
import { handleSkillsSupportsCommand } from "./skills_supports.js";
import {
  formatSquireItemsSectionMarkdown,
  formatSquireSkillsSectionMarkdown,
} from "./squire_format.js";

function resolveTarget(
  parsed: ReturnType<typeof parseSubFlags>,
  env: Readonly<NodeJS.ProcessEnv>,
): string {
  return resolveTargetSlot(parsed.strings.get("--target") ?? parsed.strings.get("--slot"), env);
}

async function handleSummaryCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    { booleans: ["--full"], strings: ["--target", "--slot"] },
    "summary",
  );
  const target = resolveTarget(parsed, ctx.env);
  const full = parsed.booleans.get("--full") === true;
  const res = await callDaemon(
    "summary",
    { target, ...(full ? { full: true } : {}) },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    appendReviewBoundaryLine(formatSummaryMarkdown(res, undefined, resolveDisplayLang(ctx)), res),
  );
}

async function handleAuditCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--all-red"],
      strings: ["--target", "--slot", "--overcap", "--chaos-floor"],
    },
    "audit",
  );
  const target = resolveTarget(parsed, ctx.env);
  const overcap = parseIntFlag(parsed.strings.get("--overcap"), "--overcap", {
    min: 0,
    max: 100,
    fallback: 15,
  });
  const chaosFloor = parseIntFlag(parsed.strings.get("--chaos-floor"), "--chaos-floor", {
    min: -60,
    max: 90,
    fallback: 0,
  });
  const allRed = parsed.booleans.get("--all-red") === true;
  const res = await callDaemon(
    "audit",
    {
      target,
      overcap,
      chaos_floor: chaosFloor,
      ...(allRed ? { all_red: true } : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    formatAuditMarkdown(res, { lang: resolveDisplayLang(ctx), verbose: allRed }),
  );
}

async function handleDiagnoseCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      positionals: 1,
      booleans: ["--clipboard", "--node-power", "--all-red", "--full"],
      strings: ["--target", "--slot", "--overcap", "--chaos-floor", "--file"],
    },
    "diagnose",
  );

  const target = resolveTarget(parsed, ctx.env);
  const overcap = parseIntFlag(parsed.strings.get("--overcap"), "--overcap", {
    min: 0,
    max: 100,
    fallback: 15,
  });
  const chaosFloor = parseIntFlag(parsed.strings.get("--chaos-floor"), "--chaos-floor", {
    min: -60,
    max: 90,
    fallback: 0,
  });
  const includeNodePower = parsed.booleans.get("--node-power") === true;
  const allRed = parsed.booleans.get("--all-red") === true;
  const full = parsed.booleans.get("--full") === true;

  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const fileFlag = parsed.strings.get("--file");
  const inlinePos = parsed.positionals[0];

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const rpcParams: DaemonRpcParams<"diagnose"> = {
    target,
    overcap,
    chaos_floor: chaosFloor,
    node_power: includeNodePower,
    ...(allRed ? { all_red: true } : {}),
    ...(full ? { full: true } : {}),
    ...(isOffline ? { offline: true } : {}),
    ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
    ...(ctx.flags.autonomous ? { autonomous: true } : {}),
  };

  if (useClipboard || fileFlag !== undefined || inlinePos !== undefined) {
    const resolvedInput = resolveCliInput({
      inline: inlinePos,
      filePath: fileFlag,
      useClipboard,
      cwd: ctx.cwd,
      io: ctx.io,
      platform: ctx.options.platform,
      clipboardRunner: ctx.options.clipboardRunner,
    });
    const isJsonFile =
      !resolvedInput.fromClipboard &&
      resolvedInput.sourceLabel.toLowerCase().endsWith(".json") &&
      fs.existsSync(resolvedInput.sourceLabel);
    rpcParams.source = isJsonFile ? resolvedInput.sourceLabel : resolvedInput.content;
    rpcParams.sourceLabel =
      resolvedInput.sourceLabel !== "inline" &&
      resolvedInput.sourceLabel !== "stdin" &&
      !resolvedInput.fromClipboard
        ? path.basename(resolvedInput.sourceLabel)
        : resolvedInput.sourceLabel;
  }

  const res = await callDaemon("diagnose", rpcParams, {
    runtimeDir: ctx.runtimeDir,
    env: ctx.env,
    platform: ctx.options.platform,
  });
  const summaryRec = isRecord(res.summary) ? res.summary : {};
  const auditRec = isRecord(res.audit) ? res.audit : {};
  const auditForMd = {
    ...auditRec,
    ...(isUnknownArray(auditRec.findings)
      ? {}
      : { findings: isUnknownArray(res.findings) ? res.findings : [] }),
    ...(isUnknownArray(auditRec.cookbookNotes)
      ? {}
      : isUnknownArray(res.cookbookNotes)
        ? { cookbookNotes: res.cookbookNotes }
        : {}),
  };
  const banner = formatRedTextBanner(res.redTextGate ?? auditRec.redTextGate);
  const topWarns: readonly unknown[] = isUnknownArray(res.warnings) ? res.warnings : [];
  const gateWarns = topWarns.filter(
    (w): w is string => typeof w === "string" && w.includes("[RED-TEXT-GATE]"),
  );
  const lang = resolveDisplayLang(ctx);
  const nodePowerMd = isRecord(res.nodePower) ? formatNodePowerMarkdown(res.nodePower, lang) : "";
  const treeHintsLines =
    isRecord(res.treeHealthHints) &&
    res.treeHealthHints.hasIssues === true &&
    isUnknownArray(res.treeHealthHints.summaryLines)
      ? res.treeHealthHints.summaryLines
          .filter((ln): ln is string => typeof ln === "string" && ln.trim().length > 0)
          .slice(0, 2)
      : [];
  const mdParts = [
    ...(banner !== null ? [banner] : []),
    ...(banner === null && gateWarns.length > 0 ? [gateWarns.map((w) => `> ${w}`).join("\n")] : []),
    formatSummaryMarkdown(summaryRec, auditRec, lang),
    formatAuditMarkdown(auditForMd, { includeBanner: false, lang, verbose: full || allRed }),
    ...(nodePowerMd.length > 0 ? [nodePowerMd] : []),
    ...(treeHintsLines.length > 0 ? [treeHintsLines.join("\n")] : []),
  ];
  const mdText = mdParts.join("\n\n");
  return emitCommandOutput(
    ctx,
    res,
    appendReviewBoundaryLine(mdText, isRecord(res.summary) ? res.summary : res),
  );
}

async function handleItemsCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    {
      booleans: ["--include-raw", "--full", "--squire"],
      strings: ["--slot", "--target"],
    },
    "items",
  );
  const squireMode = parsed.booleans.get("--squire") === true;
  const includeRaw = parsed.booleans.get("--include-raw") === true;
  const rawSlot = parsed.strings.get("--slot");
  const canonSlot =
    rawSlot !== undefined && rawSlot.trim().length > 0
      ? squireMode
        ? normalizeSquireEquipmentSlot(rawSlot)
        : normalizePoe2EquipmentSlot(rawSlot, { command: "items" })
      : undefined;
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const full = parsed.booleans.get("--full") === true;
  const effectiveIncludeRaw = includeRaw || full;
  const res = await callDaemon(
    "items",
    {
      target,
      ...(canonSlot !== undefined ? { slot: canonSlot } : {}),
      include_raw: effectiveIncludeRaw,
      ...(full ? { full: true } : {}),
      ...(squireMode ? { squire: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const lang = resolveDisplayLang(ctx);
  const md = squireMode
    ? formatSquireItemsSectionMarkdown(res.squire, {
        dedicated: true,
        slot: canonSlot,
        includeRaw: effectiveIncludeRaw,
        lang,
      })
    : formatItemsMarkdown(res, canonSlot, lang, { includeRaw: effectiveIncludeRaw, full });
  return emitCommandOutput(ctx, res, md);
}

function formatMultiStatSetTag(
  record: Readonly<Record<string, unknown>>,
  includeAvailable: boolean,
): string {
  const idx = typeof record.statSetIndex === "number" ? Math.trunc(record.statSetIndex) : 0;
  const count = typeof record.statSetCount === "number" ? Math.trunc(record.statSetCount) : 0;
  const avail = isUnknownArray(record.availableStatSets)
    ? record.availableStatSets.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  const totalCount = Math.max(count, avail.length);
  if (idx <= 0 || totalCount <= 1) {
    return "";
  }
  const label = readStringOr(record, "statSetLabel").trim();
  const base =
    label.length > 0 ? `StatSet #${idx}/${totalCount}: ${label}` : `StatSet #${idx}/${totalCount}`;
  if (!includeAvailable || avail.length <= 1) {
    return ` [${base}]`;
  }
  const availText = avail
    .map((opt) => {
      const oi = readNumberOr(opt, "index", 0);
      const ol = readStringOr(opt, "label").trim();
      return oi > 0 && ol.length > 0 ? `#${oi} ${ol}` : ol;
    })
    .filter((s) => s.length > 0)
    .join(", ");
  return availText.length > 0 ? ` [${base}; avail: ${availText}]` : ` [${base}]`;
}

async function handleSkillsCommand(ctx: CliCommandContext): Promise<number> {
  if (ctx.subArgs[0]?.trim().toLowerCase() === "supports") {
    return handleSkillsSupportsCommand(ctx);
  }
  const parsed = parseSubFlags(
    ctx.subArgs,
    { booleans: ["--full"], strings: ["--target", "--slot"] },
    "skills",
  );
  const target = resolveTarget(parsed, ctx.env);
  const full = parsed.booleans.get("--full") === true;
  const res = await callDaemon(
    "skills",
    { target, ...(full ? { full: true } : {}) },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const groups: readonly unknown[] = isUnknownArray(res.groups) ? res.groups : [];
  const mainIdx = readNumberOr(res, "mainSocketGroup", 1);
  const lang = resolveDisplayLang(ctx);
  const lines = [`### PoE2 Skill Groups (main=#${mainIdx}, total=${groups.length})`];
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    if (!isRecord(g)) continue;
    const marker = i + 1 === mainIdx ? "*" : " ";
    const { title, gemSummary } = resolveSkillGroupLabel(g, lang);
    const slotTag = readStringOr(g, "slot").trim();
    const slotSuffix = slotTag.length > 0 ? ` [${slotTag}]` : "";
    const statSetSuffix = formatMultiStatSetTag(g, false);
    const detailSuffix = gemSummary.length > 0 ? ` — ${gemSummary}` : "";
    lines.push(
      `- [${marker}#${i + 1}] ${title}${slotSuffix}${statSetSuffix} (enabled=${String(g.enabled ?? true)})${detailSuffix}`,
    );
  }
  const skillSets = isUnknownArray(res.skillSets)
    ? res.skillSets.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  if (skillSets.length > 1) {
    const parts = skillSets.map((s) => {
      const id = s.id !== undefined ? String(s.id) : "?";
      const title = readStringOr(s, "title").trim() || `#${id}`;
      return `${s.active === true ? "*" : ""}#${id} ${title}`;
    });
    lines.push(`- Skill Sets (${skillSets.length}): ${parts.join(" | ")}`);
  }
  const activeDetails = isUnknownArray(res.activeSkillDetails)
    ? res.activeSkillDetails.filter((d): d is Record<string, unknown> => isRecord(d))
    : [];
  if (activeDetails.length > 0) {
    lines.push("#### Active Skill Inherent Properties & Quality");
    const externalQualitySet = new Set<string>();
    for (const det of activeDetails) {
      if (isUnknownArray(det.externalQualitySources)) {
        for (const src of det.externalQualitySources) {
          if (typeof src === "string" && src.trim().length > 0) {
            externalQualitySet.add(src.trim());
          }
        }
      }
    }
    for (const det of activeDetails.slice(0, 6)) {
      const nm = pickLocalizedField(det, ["nameZh"], ["name"], lang, "Skill");
      const gemQ = readNumberOr(det, "gemQuality", 0);
      const effQ = typeof det.effectiveQuality === "number" ? det.effectiveQuality : undefined;
      const qualText = effQ !== undefined && effQ !== gemQ ? `Q${gemQ} (eff Q${effQ})` : `Q${gemQ}`;
      const qStats = isUnknownArray(det.inherentQualityStats)
        ? det.inherentQualityStats
            .filter((q): q is Record<string, unknown> => isRecord(q))
            .map((q) => readStringOr(q, "label").trim())
            .filter((l) => l.length > 0)
        : [];
      const activeAltStats = isUnknownArray(det.gemlingAltQualityStats)
        ? det.gemlingAltQualityStats
            .filter((q): q is Record<string, unknown> => isRecord(q) && q.active === true)
            .map((q) => readStringOr(q, "label").trim())
            .filter((l) => l.length > 0)
        : [];
      const statSetPart = formatMultiStatSetTag(det, true);
      const qPart = qStats.length > 0 ? ` | inherent Q: ${qStats.join("; ")}` : "";
      const altPart =
        activeAltStats.length > 0
          ? ` | gemling alt Q (Advanced Thaumaturgy): ${activeAltStats.join("; ")}`
          : "";
      lines.push(
        `- [G#${readNumberOr(det, "groupIndex", 1)}] ${nm} (L${readNumberOr(det, "level", 1)}/${qualText})${statSetPart}${qPart}${altPart}`,
      );
    }
    if (activeDetails.length > 6) {
      const omitted = activeDetails.length - 6;
      lines.push(
        isZhDisplayLang(lang)
          ? `- … 其余 ${omitted} 条主动技能详情已省略，请用 \`--json\` 查看完整列表。`
          : `- ... ${omitted} more active skill detail(s) omitted; use \`--json\` to view all.`,
      );
    }
    if (externalQualitySet.size > 0) {
      lines.push("#### External Quality Sources");
      for (const src of externalQualitySet) {
        lines.push(`- ${src}`);
      }
    }
  }
  const squireSkillsMd = formatSquireSkillsSectionMarkdown(res.squire, lang);
  if (squireSkillsMd.length > 0) {
    lines.push(squireSkillsMd);
  }
  return emitCommandOutput(ctx, res, lines.join("\n"));
}

async function handleConfigCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    ctx.subArgs,
    { booleans: ["--full"], strings: ["--target", "--slot"] },
    "config",
  );
  const target = resolveTarget(parsed, ctx.env);
  const full = parsed.booleans.get("--full") === true;
  const res = await callDaemon(
    "config_list",
    { target, ...(full ? { full: true } : {}) },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  const inputs = isRecord(res.inputs) ? res.inputs : {};
  const inputEntries = Object.entries(inputs).sort(([a], [b]) => a.localeCompare(b));
  const customMods = readStringOr(res, "customMods");
  const lines = [`### PoB2 Configuration (inputs=${inputEntries.length})`];
  for (const [k, v] of inputEntries) {
    const rendered = typeof v === "string" ? v.replace(/\s*\r?\n\s*/g, " ; ") : String(v);
    lines.push(`- \`${k}\` = ${rendered}`);
  }
  lines.push(customMods.length > 0 ? `- Custom Mods:\n${customMods}` : "- Custom Mods: (none)");
  const configSets = isUnknownArray(res.configSets)
    ? res.configSets.filter((s): s is Record<string, unknown> => isRecord(s))
    : [];
  if (configSets.length > 1) {
    const activeCfgId = res.activeConfigSetId !== undefined ? String(res.activeConfigSetId) : "";
    const parts = configSets.map((s) => {
      const id = s.id !== undefined ? String(s.id) : "?";
      const title = readStringOr(s, "title").trim() || `#${id}`;
      return `${id === activeCfgId ? "*" : ""}#${id} ${title}`;
    });
    lines.push(`- Config Sets (${configSets.length}): ${parts.join(" | ")}`);
  }
  return emitCommandOutput(ctx, res, lines.join("\n"));
}

export function registerInspectCommands(registry: CliCommandRegistry): void {
  registry.register({
    name: "summary",
    summary: "Show PoE2 build headline summary (DPS, EHP, Life, Spirit, Resists, version stamp).",
    usage: "[--target main|compare] [--full]",
    handler: handleSummaryCommand,
  });

  registry.register({
    name: "diagnose",
    summary:
      "One-shot PoE2 build diagnosis (optional <source>/--clipboard load + summary + deep audit + notes).",
    usage:
      "[<source>] [--clipboard] [--target main|compare] [--overcap 15] [--chaos-floor 0] [--node-power] [--all-red] [--full]",
    handler: handleDiagnoseCommand,
  });

  registry.register({
    name: "audit",
    summary:
      "Run PoE2 deep audit (4-dim dehydration, red-text/unsimulated triage, QuestRewards, Lineage conflicts, OOM curve, Vaal limbs).",
    usage: "[--target main|compare] [--overcap 15] [--chaos-floor 0] [--all-red]",
    handler: handleAuditCommand,
  });

  registry.register({
    name: "items",
    summary: "Inspect equipped PoE2 items and slots (use --squire for Knight Squire 6-slot gear).",
    usage: "[--squire] [--slot <slot>] [--include-raw] [--full] [--target main|compare]",
    handler: handleItemsCommand,
  });

  registry.register({
    name: "skills",
    summary: "Inspect PoE2 skill groups, gems, weapon-set bindings, and live CoW support ranking.",
    usage: "[supports ...] [--target main|compare] [--full]",
    subcommands: [
      {
        name: "supports",
        usage:
          "[--group <n>] [--part <p>|--only-part <p>|--all-parts] [--exclude-part <p>] [--require-type <T>|--only-require <T>] [--lineage|--no-lineage] [--tier <n>] [--family <f>] [--include-rage] [--replace <gemIdx>] [--config key=val]... [--rank dps|ehp] [--top 15] [--max-candidates 150] [--gem-level <n>] [--gem-quality <n>] [--target main|compare]",
        summary:
          "Zero-residue CoW batch ranking of compatible support gems for a build skill group.",
      },
    ],
    handler: handleSkillsCommand,
  });

  registry.register({
    name: "config",
    summary: "Inspect PoB2 Configuration toggles and custom modifiers.",
    usage: "[--target main|compare] [--full]",
    handler: handleConfigCommand,
  });
}
