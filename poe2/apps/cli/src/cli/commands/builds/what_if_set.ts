// SPDX-License-Identifier: GPL-3.0-only
import { makeNoOpError } from "@pob4agents/analyzer";
import {
  AppError,
  EXIT_CODES,
  echoArg,
  isRecord,
  isUnknownArray,
  readNumberOr,
  readStringOr,
} from "@pob4agents/core";
import { callDaemon } from "../../../daemon/index.js";
import { parseIntFlag, parseSubFlags, resolveTargetSlot } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";

function parseSetIdFlag(raw: string | undefined, flagName: string): number | string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64 || /[\r\n]/.test(trimmed)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' expects a valid set ID (got '${echoArg(raw)}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    if (!/^[1-9]\d*$/.test(trimmed)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '${flagName}' expects a positive integer or non-numeric set ID (got '${echoArg(raw)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const parsed = Number(trimmed);
    if (!Number.isSafeInteger(parsed) || String(parsed) !== trimmed) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '${flagName}' exceeds safe integer range (got '${echoArg(raw)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return parsed;
  }
  return trimmed;
}

function formatSetListLine(label: string, rawList: unknown): string {
  const list = isUnknownArray(rawList)
    ? rawList.filter((e): e is Record<string, unknown> => isRecord(e))
    : [];
  if (list.length === 0) {
    return `- ${label}: (none)`;
  }
  const parts = list.map((entry) => {
    const id = entry.id !== undefined ? String(entry.id) : "?";
    const title = readStringOr(entry, "title").trim() || `#${id}`;
    const mark = entry.active === true ? "*" : "";
    return `${mark}#${id} ${title}`;
  });
  return `- ${label} (${list.length}): ${parts.join(" | ")}`;
}

export function formatBuildSetsMarkdown(res: Readonly<Record<string, unknown>>): string {
  return [
    "### PoE2 Build Sets (ItemSet / SkillSet / TreeSpec / ConfigSet)",
    formatSetListLine("ItemSets", res.itemSets),
    formatSetListLine("SkillSets", res.skillSets),
    formatSetListLine("TreeSpecs", res.specs),
    formatSetListLine("ConfigSets", res.configSets),
  ].join("\n");
}

function formatSetSwitchMarkdown(res: Readonly<Record<string, unknown>>): string {
  const committed = res.committed === true;
  const restored = res.restored === true;
  const target = readStringOr(res, "target", "main");
  const modeLabel = committed ? "APPLIED" : restored ? "TRIAL (restored)" : "TRIAL";
  const lines = [`### PoE2 Set Switch (${modeLabel} | slot=\`${target}\`)`];

  const switches = isUnknownArray(res.switches) ? res.switches : [];
  for (const sw of switches) {
    if (!isRecord(sw)) continue;
    const domain = readStringOr(sw, "domain", "set");
    const fromId = sw.fromId !== undefined && sw.fromId !== null ? String(sw.fromId) : "?";
    const toId = sw.toId !== undefined && sw.toId !== null ? String(sw.toId) : "?";
    const fromTitle = readStringOr(sw, "fromTitle").trim();
    const toTitle = readStringOr(sw, "toTitle").trim();
    const fromPart = fromTitle.length > 0 ? `#${fromId} (${fromTitle})` : `#${fromId}`;
    const toPart = toTitle.length > 0 ? `#${toId} (${toTitle})` : `#${toId}`;
    lines.push(`- ${domain}: ${fromPart} -> ${toPart}`);
  }

  const delta = isRecord(res.delta) ? res.delta : {};
  for (const [metric, entry] of Object.entries(delta)) {
    if (!isRecord(entry)) continue;
    const before = readNumberOr(entry, "before", 0);
    const after = readNumberOr(entry, "after", 0);
    const d = readNumberOr(entry, "delta", 0);
    const pct =
      typeof entry.deltaPct === "number" ? ` (${d >= 0 ? "+" : ""}${entry.deltaPct}%)` : "";
    lines.push(`- ${metric}: ${before} -> ${after} (${d >= 0 ? "+" : ""}${d}${pct})`);
  }

  if (typeof res.restoreFallback === "string" && res.restoreFallback.length > 0) {
    lines.push(`- [restoreFallback] ${res.restoreFallback}`);
  }
  const warnings = isUnknownArray(res.warnings) ? res.warnings : [];
  for (const w of warnings) {
    if (typeof w === "string" && w.length > 0) {
      lines.push(`- [warning] ${w}`);
    }
  }
  return lines.join("\n");
}

export async function handleWhatIfSet(
  ctx: CliCommandContext,
  args: readonly string[],
): Promise<number> {
  const parsed = parseSubFlags(
    args,
    {
      booleans: ["--list", "--apply", "--commit"],
      strings: ["--target", "--item-set", "--skill-set", "--spec-id", "--config-set"],
    },
    "what-if set",
  );
  const target = resolveTargetSlot(parsed.strings.get("--target"), ctx.env);
  const listOnly = parsed.booleans.get("--list") === true;
  const commit =
    parsed.booleans.get("--apply") === true || parsed.booleans.get("--commit") === true;

  const itemSetId = parseSetIdFlag(parsed.strings.get("--item-set"), "--item-set");
  const skillSetId = parseSetIdFlag(parsed.strings.get("--skill-set"), "--skill-set");
  const specId = parseIntFlag(parsed.strings.get("--spec-id"), "--spec-id", { min: 1 });
  const configSetId = parseSetIdFlag(parsed.strings.get("--config-set"), "--config-set");

  const hasTargets =
    itemSetId !== undefined ||
    skillSetId !== undefined ||
    specId !== undefined ||
    configSetId !== undefined;

  if (listOnly) {
    if (hasTargets || commit) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot combine --list with set switch target flags or --apply/--commit.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const res = await callDaemon(
      "sets",
      { target },
      { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
    );
    return emitCommandOutput(ctx, res, formatBuildSetsMarkdown(res));
  }

  if (!hasTargets) {
    throw makeNoOpError(
      "what-if set requires --list or at least one of --item-set, --skill-set, --spec-id, or --config-set (POE2-NO-OP).",
    );
  }

  const res = await callDaemon(
    "switch_set",
    {
      target,
      ...(itemSetId !== undefined ? { item_set_id: itemSetId } : {}),
      ...(skillSetId !== undefined ? { skill_set_id: skillSetId } : {}),
      ...(specId !== undefined ? { spec_id: specId } : {}),
      ...(configSetId !== undefined ? { config_set_id: configSetId } : {}),
      commit,
      ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
      ...(ctx.flags.autonomous ? { autonomous: true } : {}),
    },
    { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform, timeoutMs: 90_000 },
  );
  return emitCommandOutput(ctx, res, formatSetSwitchMarkdown(res));
}
