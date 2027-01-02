// SPDX-License-Identifier: GPL-3.0-only
import {
  extractVetFacts,
  renderVetShortCard,
  type VetCardProjection,
} from "@pob4agents/analyzer/vet";
import { AppError, EXIT_CODES, echoArg, GAME_ID, isRecord, shareCodeToXml } from "@pob4agents/core";
import type { VetCardMode } from "@pob4agents/schema";
import { callDaemon } from "../../../daemon/index.js";
import { sanitizeClipboardBuildImportError } from "../../clipboard.js";
import { emitCommandOutput } from "../../output.js";
import type { CliCommandContext } from "../../types.js";

export interface ParsedCardFlags {
  readonly enabled: boolean;
  readonly mode: VetCardMode;
  readonly format: "md" | "qq" | "json";
}

const RECOGNIZED_CARD_MODES: ReadonlySet<string> = new Set(["vet", "self-fix", "self_fix"]);

/**
 * Expand bare `--card` into `["--card", "vet"]` UNLESS the next token is an explicitly recognized
 * card mode (`vet` | `self-fix` | `self_fix`), so `pob2 load --card build.xml` or
 * `pob2 load --card https://...` never swallows a positional build path/URL as the card mode.
 * Explicit invalid values (`--card=bogus` or trailing extra arg `load guide.txt --card bogus`)
 * still fail cleanly with `POE2-INVALID-ARGS`.
 */
export function normalizeOptionalCardFlagArgs(subArgs: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < subArgs.length; i += 1) {
    const token = subArgs[i];
    if (token === undefined) continue;
    if (token === "--") {
      out.push(...subArgs.slice(i));
      break;
    }
    if (token === "--card") {
      const next = subArgs[i + 1];
      if (next === undefined || !RECOGNIZED_CARD_MODES.has(next.trim().toLowerCase())) {
        out.push("--card", "vet");
        continue;
      }
    }
    out.push(token);
  }
  return out;
}

export function parseCardFlags(
  rawCard: string | undefined,
  rawCardFormat: string | undefined,
  commandLabel: string,
): ParsedCardFlags {
  if (rawCard === undefined) {
    if (rawCardFormat !== undefined) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Flag '--card-format' on '${commandLabel}' requires '--card [vet|self-fix]'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    return { enabled: false, mode: "vet", format: "md" };
  }

  const normMode = rawCard.trim().toLowerCase();
  let mode: VetCardMode;
  if (normMode === "vet" || normMode.length === 0) {
    mode = "vet";
  } else if (normMode === "self-fix" || normMode === "self_fix") {
    mode = "self_fix";
  } else {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid '--card' mode '${echoArg(rawCard)}' on '${commandLabel}'; expected 'vet' or 'self-fix'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  const normFmt = (rawCardFormat ?? "md").trim().toLowerCase();
  let format: "md" | "qq" | "json";
  if (normFmt === "md" || normFmt === "qq" || normFmt === "json") {
    format = normFmt;
  } else {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Invalid '--card-format' '${echoArg(rawCardFormat ?? "")}' on '${commandLabel}'; expected 'md', 'qq', or 'json'.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }

  return { enabled: true, mode, format };
}

/**
 * Detect whether raw input is plain text / video transcript without PoB2 XML, share code, or URL.
 */
export function isPlainNoLinkGuideText(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.startsWith("<") || trimmed.startsWith("{")) return false;
  if (/^(?:https?:\/\/|pob2:\/\/)/i.test(trimmed)) return false;
  if (/^[A-Za-z0-9_-]{32,}$/.test(trimmed)) return false;
  return true;
}

export function tryRecoverRawXml(payload: string | undefined): string | undefined {
  if (payload === undefined) return undefined;
  const trimmed = payload.trim();
  if (trimmed.startsWith("<")) return trimmed;
  if (/^[A-Za-z0-9_-]{32,}$/.test(trimmed)) {
    try {
      return shareCodeToXml(trimmed);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export async function emitVetShortCardOutput(params: {
  readonly ctx: CliCommandContext;
  readonly cardFlags: ParsedCardFlags;
  readonly sourceKind: "xml" | "share_link" | "no_link_guide";
  readonly sourceLabel: string;
  readonly rawXml?: string | undefined;
  readonly rawText?: string | undefined;
  readonly diagnoseRaw?: unknown;
}): Promise<number> {
  const { ctx, cardFlags, sourceKind, sourceLabel, rawXml, rawText, diagnoseRaw } = params;
  const diagnoseRecord = isRecord(diagnoseRaw) ? diagnoseRaw : undefined;
  const facts = await extractVetFacts({
    mode: cardFlags.mode,
    sourceKind,
    sourceLabel,
    ...(rawXml !== undefined ? { rawXml } : {}),
    ...(rawText !== undefined ? { rawText } : {}),
    ...(diagnoseRecord !== undefined ? { diagnoseRecord } : {}),
  });
  const projection: VetCardProjection = cardFlags.format === "qq" ? "qq" : "md";
  const rendered = renderVetShortCard(facts, { projection });
  // P3-4: Strip private `internalGateKey` from user-facing CLI JSON card output.
  const { internalGateKey: _omitInternalGateKey, ...publicRedTextGate } =
    rendered.facts.redTextGate;
  const publicFacts = {
    ...rendered.facts,
    redTextGate: publicRedTextGate,
  };
  const payload: Record<string, unknown> = {
    ok: true,
    game: GAME_ID,
    cardMode: rendered.mode,
    cardFormat: cardFlags.format,
    projection: rendered.projection,
    utf8Bytes: rendered.utf8Bytes,
    maxBytes: rendered.maxBytes,
    card: rendered.text,
    facts: publicFacts,
  };

  if (cardFlags.format === "json" && !ctx.flags.json) {
    const jsonCtx: CliCommandContext = {
      ...ctx,
      flags: { ...ctx.flags, json: true },
    };
    return emitCommandOutput(jsonCtx, payload, rendered.text, { bypassOutputValve: true });
  }
  return emitCommandOutput(ctx, payload, rendered.text, { bypassOutputValve: true });
}

export async function runLoadVetCardMode(params: {
  readonly ctx: CliCommandContext;
  readonly cardFlags: ParsedCardFlags;
  readonly target: string;
  readonly effectiveSourcePayload: string;
  readonly effectiveSourceLabel: string;
  readonly preResolvedXml: string | undefined;
  readonly fromClipboard: boolean;
  readonly isOffline: boolean;
}): Promise<number> {
  const {
    ctx,
    cardFlags,
    target,
    effectiveSourcePayload,
    effectiveSourceLabel,
    preResolvedXml,
    fromClipboard,
    isOffline,
  } = params;
  const rawXml = preResolvedXml ?? tryRecoverRawXml(effectiveSourcePayload);
  let diagRes: Record<string, unknown> | undefined;
  try {
    diagRes = await callDaemon(
      "diagnose",
      {
        target,
        source: effectiveSourcePayload,
        sourceLabel: effectiveSourceLabel,
        full: true,
        include: ["items", "skills", "spirit"],
        ...(isOffline ? { offline: true } : {}),
        ...(ctx.flags.redTextAck !== undefined ? { red_text_ack: ctx.flags.redTextAck } : {}),
        ...(ctx.flags.autonomous ? { autonomous: true } : {}),
        consume_soft_banner: false,
      },
      { runtimeDir: ctx.runtimeDir, env: ctx.env, platform: ctx.options.platform },
    );
  } catch (err) {
    if (!(isOffline && rawXml !== undefined)) {
      if (fromClipboard && err instanceof AppError) {
        throw sanitizeClipboardBuildImportError(err);
      }
      throw err;
    }
  }
  return emitVetShortCardOutput({
    ctx,
    cardFlags,
    sourceKind: preResolvedXml !== undefined ? "share_link" : "xml",
    sourceLabel: effectiveSourceLabel,
    rawXml,
    diagnoseRaw: diagRes,
  });
}
