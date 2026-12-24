// SPDX-License-Identifier: GPL-3.0-only
/**
 * pob2 craft inspect plus the stale-base helpers shared with the other craft
 * subcommands. Split out of craft.ts to keep both files inside the code budget.
 */
import { AppError, EXIT_CODES } from "@pob4agents/core";
import {
  evaluateItemDivineEv,
  inspectBasePool,
  inspectItemText,
  type ModPoolEngine,
  type StaleBaseWarning,
} from "@pob4agents/craft";
import { loadCraftEngine } from "../../../assets/data_loader.js";
import { parseIntFlag, parseSubFlags } from "../../args.js";
import { resolveCliInput } from "../../clipboard.js";
import { resolveDisplayLang } from "../../display_lang.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";
import {
  formatBasePoolMarkdown,
  formatDivineEvMarkdown,
  formatInspectMarkdown,
  serializeInspectionReport,
} from "./format.js";

export function handleCraftInspect(ctx: CliCommandContext, args: readonly string[]): number {
  const parsed = parseSubFlags(
    args,
    {
      positionals: 1,
      booleans: ["--clipboard", "--divine"],
      strings: ["--text", "--file", "--base", "--ilvl", "--lever"],
      multiples: ["--omen"],
    },
    "craft inspect",
  );
  const engine = loadCraftEngine({
    assetsDir: ctx.options.assetsDir,
    cwd: ctx.cwd,
    env: ctx.env,
  });

  const baseOverride = parsed.strings.get("--base");
  const ilvlOverride = parseIntFlag(parsed.strings.get("--ilvl"), "--ilvl", { min: 1, max: 100 });
  const textArg = parsed.strings.get("--text") ?? parsed.positionals[0];
  const fileArg = parsed.strings.get("--file");
  const useClipboard = parsed.booleans.get("--clipboard") === true;
  const wantDivine = parsed.booleans.get("--divine") === true;

  if (textArg === undefined && fileArg === undefined && !useClipboard) {
    if (wantDivine) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "`craft inspect --divine` requires concrete item text (--text, --file, or --clipboard) and cannot be combined with --base alone.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (baseOverride === undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "craft inspect requires --text, --file, --clipboard, or --base <BaseName>.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const leverFlag = parsed.strings.get("--lever");
    const omensFlag = parsed.multiples.get("--omen");
    const baseReport = inspectBasePool(baseOverride, engine, {
      ...(ilvlOverride !== undefined ? { ilvl: ilvlOverride } : {}),
      ...(leverFlag !== undefined ? { leverName: leverFlag } : {}),
      ...(omensFlag !== undefined ? { omens: omensFlag } : {}),
    });
    const display = { engine, lang: resolveDisplayLang(ctx) };
    return emitCommandOutput(ctx, { ...baseReport }, formatBasePoolMarkdown(baseReport, display));
  }

  const resolved = resolveCliInput({
    inline: textArg,
    filePath: fileArg,
    useClipboard,
    cwd: ctx.cwd,
    io: ctx.io,
    platform: ctx.options.platform,
    clipboardRunner: ctx.options.clipboardRunner,
  });

  const rep = inspectItemText(resolved.content, engine, {
    ...(baseOverride !== undefined ? { baseOverride } : {}),
    ...(ilvlOverride !== undefined ? { ilvlOverride } : {}),
  });
  const display = { engine, lang: resolveDisplayLang(ctx) };
  if (!wantDivine) {
    return emitCommandOutput(
      ctx,
      serializeInspectionReport(rep),
      formatInspectMarkdown(rep, undefined, display),
    );
  }
  const divineEv = evaluateItemDivineEv(resolved.content);
  return emitCommandOutput(
    ctx,
    { ...serializeInspectionReport(rep), divineEv },
    `${formatInspectMarkdown(rep, undefined, display)}\n${formatDivineEvMarkdown(divineEv)}`,
  );
}

/**
 * `#34-B3`: a `--base` with a removed PoE2 0.1 prefix (`Expert`, `Advanced`) still maps to the
 * current base, and the output says so the same way `craft inspect` does.
 */
export function staleBaseFields(
  engine: ModPoolEngine,
  baseName: string,
): { readonly staleBaseWarning?: StaleBaseWarning } {
  const warning = engine.resolveBaseDetailed(baseName).staleBaseWarning;
  return warning === null ? {} : { staleBaseWarning: warning };
}

/** `md` with the stale-base message on its own line, when there is one. */
export function withStaleBaseNote(
  md: string,
  stale: { readonly staleBaseWarning?: StaleBaseWarning },
): string {
  return stale.staleBaseWarning === undefined ? md : `${md}\n${stale.staleBaseWarning.message}`;
}
