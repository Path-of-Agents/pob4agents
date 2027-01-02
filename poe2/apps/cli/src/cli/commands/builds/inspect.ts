// SPDX-License-Identifier: GPL-3.0-only

import fs from "node:fs";
import path from "node:path";
import { parseDiagnoseIncludeSections } from "@pob4agents/analyzer";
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
import { registerCommandFromSpec } from "../command_specs.js";
import { formatAuditMarkdown, formatRedTextBanner } from "./audit_format.js";
import {
  appendReviewBoundaryLine,
  formatItemsMarkdown,
  formatNodePowerMarkdown,
  formatSummaryMarkdown,
  resolveSkillGroupLabel,
} from "./inspect_format.js";
import { formatIncludedSectionsMarkdown } from "./intake_format.js";
import { handleSkillsSupportsCommand } from "./skills_supports.js";
import {
  formatSquireItemsSectionMarkdown,
  formatSquireSkillsSectionMarkdown,
} from "./squire_format.js";
import {
  emitVetShortCardOutput,
  isPlainNoLinkGuideText,
  normalizeOptionalCardFlagArgs,
  parseCardFlags,
  tryRecoverRawXml,
} from "./vet_card_helper.js";

function resolveTarget(
  parsed: ReturnType<typeof parseSubFlags>,
  env: Readonly<NodeJS.ProcessEnv>,
): string {
  return resolveTargetSlot(parsed.strings.get("--target") ?? parsed.strings.get("--slot"), env);
}

function wantsFullRpcForDisplay(ctx: CliCommandContext, full: boolean): boolean {
  const hasProjection =
    (ctx.flags.fields !== undefined && ctx.flags.fields.trim().length > 0) ||
    (ctx.flags.section !== undefined && ctx.flags.section.trim().length > 0);
  return full || (!ctx.flags.json && !hasProjection);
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
      booleans: ["--all-red", "--full"],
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
  const full = parsed.booleans.get("--full") === true;
  const rpcFull = wantsFullRpcForDisplay(ctx, full);
  const res = await callDaemon(
    "audit",
    {
      target,
      overcap,
      chaos_floor: chaosFloor,
      ...(allRed ? { all_red: true } : {}),
      ...(rpcFull ? { full: true } : {}),
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
      ...(ctx.flags.json ? { consume_soft_banner: false } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
  );
  return emitCommandOutput(
    ctx,
    res,
    formatAuditMarkdown(res, { lang: resolveDisplayLang(ctx), verbose: allRed, full }),
  );
}

async function handleDiagnoseCommand(ctx: CliCommandContext): Promise<number> {
  const parsed = parseSubFlags(
    normalizeOptionalCardFlagArgs(ctx.subArgs),
    {
      positionals: 1,
      booleans: ["--clipboard", "--node-power", "--all-red", "--full"],
      strings: [
        "--target",
        "--slot",
        "--overcap",
        "--chaos-floor",
        "--file",
        "--include",
        "--card",
        "--card-format",
      ],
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
  const includeSections = parseDiagnoseIncludeSections(parsed.strings.get("--include"));
  const includeNodePower = parsed.booleans.get("--node-power") === true;
  const allRed = parsed.booleans.get("--all-red") === true;
  const full = parsed.booleans.get("--full") === true;
  const cardFlags = parseCardFlags(
    parsed.strings.get("--card"),
    parsed.strings.get("--card-format"),
    "diagnose",
  );
  const rpcFull = cardFlags.enabled || wantsFullRpcForDisplay(ctx, full);

  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const fileFlag = parsed.strings.get("--file");
  const inlinePos = parsed.positionals[0];

  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const effectiveInclude = cardFlags.enabled
    ? (["items", "skills", "spirit"] as const)
    : includeSections;
  const rpcParams: DaemonRpcParams<"diagnose"> = {
    target,
    overcap,
    chaos_floor: chaosFloor,
    node_power: includeNodePower,
    ...(effectiveInclude.length > 0 ? { include: effectiveInclude } : {}),
    ...(allRed ? { all_red: true } : {}),
    ...(rpcFull ? { full: true } : {}),
    ...(isOffline ? { offline: true } : {}),
    ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
    ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    ...(ctx.flags.json || cardFlags.enabled ? { consume_soft_banner: false } : {}),
  };

  let rawXmlForCard: string | undefined;
  let cardSourceLabel = target;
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
    const label =
      resolvedInput.sourceLabel !== "inline" &&
      resolvedInput.sourceLabel !== "stdin" &&
      !resolvedInput.fromClipboard
        ? path.basename(resolvedInput.sourceLabel)
        : resolvedInput.sourceLabel;
    cardSourceLabel = label;
    if (cardFlags.enabled && !isJsonFile && isPlainNoLinkGuideText(resolvedInput.content)) {
      return emitVetShortCardOutput({
        ctx,
        cardFlags,
        sourceKind: "no_link_guide",
        sourceLabel: label,
        rawText: resolvedInput.content,
      });
    }
    rawXmlForCard = isJsonFile ? undefined : tryRecoverRawXml(resolvedInput.content);
    rpcParams.source = isJsonFile ? resolvedInput.sourceLabel : resolvedInput.content;
    rpcParams.sourceLabel = label;
  }

  let res: Record<string, unknown> | undefined;
  try {
    res = await callDaemon("diagnose", rpcParams, {
      runtimeDir: ctx.runtimeDir,
      env: ctx.env,
      platform: ctx.options.platform,
    });
  } catch (err) {
    if (cardFlags.enabled && isOffline && rawXmlForCard !== undefined) {
      return emitVetShortCardOutput({
        ctx,
        cardFlags,
        sourceKind: "xml",
        sourceLabel: cardSourceLabel,
        rawXml: rawXmlForCard,
      });
    }
    throw err;
  }

  if (cardFlags.enabled) {
    if (rawXmlForCard === undefined) {
      try {
        const exp = await callDaemon(
          "export",
          { target, include_xml: true, format: "xml" },
          { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
        );
        rawXmlForCard = readStringOr(exp, "xml") || tryRecoverRawXml(readStringOr(exp, "code"));
      } catch {
        // Fallback cleanly to DiagnoseResult-only pre-compression extraction.
      }
    }
    return emitVetShortCardOutput({
      ctx,
      cardFlags,
      sourceKind: "xml",
      sourceLabel: cardSourceLabel,
      rawXml: rawXmlForCard,
      diagnoseRaw: res,
    });
  }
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
  const includedMd = formatIncludedSectionsMarkdown(res, lang);
  const mdParts = [
    ...(banner !== null ? [banner] : []),
    ...(banner === null && gateWarns.length > 0 ? [gateWarns.map((w) => `> ${w}`).join("\n")] : []),
    formatSummaryMarkdown(summaryRec, auditRec, lang),
    formatAuditMarkdown(auditForMd, { includeBanner: false, lang, verbose: full || allRed, full }),
    ...(includedMd.length > 0 ? [includedMd] : []),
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
  const rpcFull = wantsFullRpcForDisplay(ctx, full);
  const res = await callDaemon(
    "skills",
    { target, ...(rpcFull ? { full: true } : {}) },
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
    const shownDetails = full ? activeDetails : activeDetails.slice(0, 6);
    for (const det of shownDetails) {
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
    if (!full && activeDetails.length > 6) {
      const omitted = activeDetails.length - 6;
      lines.push(
        isZhDisplayLang(lang)
          ? `- … 其余 ${omitted} 条主动技能详情已省略，请用 \`--json\` 或 \`--full\` 查看完整列表。`
          : `- ... ${omitted} more active skill detail(s) omitted; use \`--json\` or \`--full\` to view all.`,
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

const DEFAULT_CONFIG_MD_INPUTS_CAP = 40;
const DEFAULT_CONFIG_MD_CUSTOM_MODS_MAX_CHARS = 1024;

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
  const shownInputs = full ? inputEntries : inputEntries.slice(0, DEFAULT_CONFIG_MD_INPUTS_CAP);
  for (const [k, v] of shownInputs) {
    const rendered = typeof v === "string" ? v.replace(/\s*\r?\n\s*/g, " ; ") : String(v);
    lines.push(`- \`${k}\` = ${rendered}`);
  }
  if (!full && inputEntries.length > DEFAULT_CONFIG_MD_INPUTS_CAP) {
    const omittedInputs = inputEntries.length - DEFAULT_CONFIG_MD_INPUTS_CAP;
    lines.push(
      `- ... ${omittedInputs} more config input(s) omitted; pass \`--full\` or \`--json\` to view all.`,
    );
  }
  if (customMods.length > 0) {
    const codepoints = Array.from(customMods);
    if (!full && codepoints.length > DEFAULT_CONFIG_MD_CUSTOM_MODS_MAX_CHARS) {
      const preview = codepoints.slice(0, DEFAULT_CONFIG_MD_CUSTOM_MODS_MAX_CHARS).join("");
      const omittedChars = codepoints.length - DEFAULT_CONFIG_MD_CUSTOM_MODS_MAX_CHARS;
      lines.push(
        `- Custom Mods (preview ${DEFAULT_CONFIG_MD_CUSTOM_MODS_MAX_CHARS}/${codepoints.length} chars):\n${preview}\n... (${omittedChars} more char(s) omitted; pass \`--full\` to view all)`,
      );
    } else {
      lines.push(`- Custom Mods:\n${customMods}`);
    }
  } else {
    lines.push("- Custom Mods: (none)");
  }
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
  registerCommandFromSpec(registry, "summary", handleSummaryCommand);
  registerCommandFromSpec(registry, "diagnose", handleDiagnoseCommand);
  registerCommandFromSpec(registry, "audit", handleAuditCommand);
  registerCommandFromSpec(registry, "items", handleItemsCommand);
  registerCommandFromSpec(registry, "skills", handleSkillsCommand);
  registerCommandFromSpec(registry, "config", handleConfigCommand);
}
