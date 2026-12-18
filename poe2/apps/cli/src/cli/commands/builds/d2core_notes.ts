// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, GAME_ID, isTruthyEnv } from "@pob4agents/core";
import {
  createNetHttpClient,
  fetchD2CoreNotes,
  isD2CoreUrl,
  resolveD2CoreAppAccessKey,
} from "@pob4agents/importers";
import { resolveProxy } from "@pob4agents/platform";
import { type ParsedSubFlags, parseIntFlag } from "../../args.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";

/**
 * Zero-engine direct notes handler for `pob2 notes <d2core_url>`.
 * Never starts or contacts the LuaJIT daemon.
 */
export async function handleD2CoreNotesCommand(
  ctx: CliCommandContext,
  parsed: ParsedSubFlags,
  rawUrl: string,
): Promise<number> {
  if (!isD2CoreUrl(rawUrl)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Unsupported positional argument '${echoArg(rawUrl)}' for 'notes'. Only d2core.com PoE2 planner URLs ('https://www.d2core.com/poe2/planner?bd=<id>') support direct no-engine notes lookup.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (parsed.strings.has("--target") || parsed.strings.has("--slot")) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Cannot combine a direct <d2core_url> with --target/--slot; direct d2core notes lookup does not use a daemon build slot.",
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const variant = parseIntFlag(parsed.strings.get("--var"), "--var", { min: 1 });
  const includeComments = parsed.booleans.get("--no-comments") !== true;
  const full = parsed.booleans.get("--full") === true;
  const sectionFilter = ctx.flags.section?.trim() || undefined;
  const isOffline = ctx.flags.offline || isTruthyEnv(ctx.env.POB2_OFFLINE);
  const effectiveProxy = resolveProxy(undefined, ctx.env);

  const client = createNetHttpClient({
    env: ctx.env,
    proxy: effectiveProxy ?? undefined,
    offline: isOffline ? true : undefined,
    transport: ctx.options.httpTransport,
    extraSecretsToRedact: [resolveD2CoreAppAccessKey(ctx.env)],
  });

  const res = await fetchD2CoreNotes(rawUrl, {
    client,
    env: ctx.env,
    offline: isOffline ? true : undefined,
    variant,
    includeComments,
    section: sectionFilter,
    full,
  });

  const payload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    sourceKind: "d2core_notes",
    hasNotes: res.markdown.length > 0,
    lineCount: res.markdown.length > 0 ? res.markdown.split("\n").length : 0,
    text: res.markdown,
    meta: res.document.meta,
    globalSections: res.document.globalSections,
    variantNotes: res.document.variantNotes,
    commentsIncluded: res.document.commentsIncluded,
    commentTotal: res.document.commentTotal,
    authorReplyCount: res.document.authorReplyCount,
    comments: res.document.comments,
    availableSections: res.document.availableSections,
    ...(res.document.filter !== undefined ? { filter: res.document.filter } : {}),
    ...(res.warnings.length > 0 ? { warnings: res.warnings } : {}),
  };

  // Clear global `section` after semantic d2core section filtering so `--fields` and `--json` still work.
  const emitCtx: CliCommandContext = {
    ...ctx,
    flags: { ...ctx.flags, section: undefined },
  };
  return emitCommandOutput(emitCtx, payload, res.markdown);
}
