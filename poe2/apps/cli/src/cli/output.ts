// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import path from "node:path";
import {
  AppError,
  applyTextOutputValve,
  EXIT_CODES,
  GAME_ID,
  isRecord,
  POE1_INSTALL_URL,
  POE1_PRODUCT,
  poe1Redirect,
  projectPayload,
  redactJsonValue,
  redactSecrets,
  renderProjectedMarkdown,
  toAppError,
} from "@pob4agents/core";
import type { CliErrorEnvelope } from "@pob4agents/schema";
import { currentLang } from "../locale/locale_cfg.js";
import { maybeAppendGlossaryFooter } from "./glossary_footer.js";
import type { CliCommandContext } from "./types.js";

export function escapeMdTableCell(raw: string): string {
  return raw
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/[\r\n]+/g, " ")
    .trim();
}

export function normalizeCliEnvelope(
  payload: Readonly<Record<string, unknown>>,
  okOverride?: boolean,
): Record<string, unknown> {
  const existingOk = payload.ok;
  const resolvedOk = typeof existingOk === "boolean" ? existingOk : (okOverride ?? true);
  const resolvedGame =
    typeof payload.game === "string" && payload.game.length > 0 ? payload.game : GAME_ID;
  const out: Record<string, unknown> = {
    ok: resolvedOk,
    game: resolvedGame,
  };
  if (Object.hasOwn(payload, "redTextGate") && payload.redTextGate !== undefined) {
    out.redTextGate = payload.redTextGate;
  }
  for (const [key, val] of Object.entries(payload)) {
    if (key !== "ok" && key !== "game" && key !== "redTextGate" && key !== "__proto__") {
      out[key] = val;
    }
  }
  return out;
}

function hasExplicitOutPath(ctx: CliCommandContext): boolean {
  return ctx.flags.outPath !== undefined && ctx.flags.outPath.trim().length > 0;
}

/** The envelope keys every payload carries; they never narrow a query. */
const ENVELOPE_ONLY_KEYS: ReadonlySet<string> = new Set(["ok", "game", "redTextGate"]);

/**
 * The top-level keys a caller could narrow to with `--section`.
 *
 * The budget refusal names them, so the caller can pick a target without
 * reading the answer it just paid for.
 */
function projectionTargets(payload: Readonly<Record<string, unknown>>): readonly string[] {
  return Object.keys(payload).filter((key) => !ENVELOPE_ONLY_KEYS.has(key));
}

function withTrailingNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

function formatOutputSize(byteLen: number): string {
  return byteLen < 1024 ? `${byteLen}B` : `${byteLen}B (${(byteLen / 1024).toFixed(1)}KB)`;
}

function budgetRefusal(
  byteLen: number,
  budget: number,
  payload?: Readonly<Record<string, unknown>>,
): AppError {
  const targets = payload !== undefined ? projectionTargets(payload) : [];
  const hint =
    targets.length > 0
      ? `The answer is ${formatOutputSize(byteLen)} and the budget is ${formatOutputSize(budget)}. Re-run with --section ${targets.join(",")} (or --fields <paths>, --slot <slot>, --limit <n>), raise --max-output-bytes, or write the full answer to a file with --out <file>.`
      : `The answer is ${formatOutputSize(byteLen)} and the budget is ${formatOutputSize(budget)}. Raise --max-output-bytes, narrow it with --fields <paths> / --section <names>, or write the full answer to a file with --out <file>.`;
  return new AppError(
    "POE2-OUTPUT-BUDGET",
    "OutputBudget",
    `Command output is ${formatOutputSize(byteLen)}, over the --max-output-bytes budget of ${formatOutputSize(budget)}; nothing was written.`,
    { exitCode: EXIT_CODES.INVALID_ARGS, hint },
  );
}

/**
 * Enforce `--max-output-bytes` against the exact UTF-8 bytes written to stdout
 * (including the trailing newline). Explicit `--out <file>` bypasses the budget
 * because the caller asked for the full answer on disk.
 */
function checkOutputBudget(
  ctx: CliCommandContext,
  safeText: string,
  payload?: Readonly<Record<string, unknown>>,
): number | null {
  const budget = ctx.flags.maxOutputBytes;
  if (budget === undefined || hasExplicitOutPath(ctx)) {
    return null;
  }
  const byteLen = Buffer.byteLength(withTrailingNewline(safeText), "utf8");
  if (byteLen > budget) {
    return emitCliError(budgetRefusal(byteLen, budget, payload), ctx);
  }
  return null;
}

function writeFinalSinkText(ctx: CliCommandContext, safeText: string): void {
  const finalText = withTrailingNewline(safeText);
  const outPath = ctx.flags.outPath;
  if (outPath !== undefined && outPath.trim().length > 0) {
    const resolved = path.resolve(ctx.cwd, outPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, finalText, "utf8");
    ctx.io.stderr(`Wrote ${resolved}\n`);
    return;
  }
  ctx.io.stdout(finalText);
}

export interface EmitCommandOutputOptions {
  readonly bypassOutputValve?: boolean | undefined;
  readonly sanitizeProjectedMarkdownPayload?:
    | ((
        projected: Readonly<Record<string, unknown>>,
        original: Readonly<Record<string, unknown>>,
      ) => Readonly<Record<string, unknown>>)
    | undefined;
}

export function emitCommandOutput(
  ctx: CliCommandContext,
  payload: Readonly<Record<string, unknown>>,
  markdownText?: string | undefined,
  options?: EmitCommandOutputOptions | undefined,
): number {
  let effectivePayload = normalizeCliEnvelope(payload, true);
  let effectiveMd = markdownText;

  const hasProjection =
    (ctx.flags.section !== undefined && ctx.flags.section.trim().length > 0) ||
    (ctx.flags.fields !== undefined && ctx.flags.fields.trim().length > 0);

  if (hasProjection) {
    const envelopeKeys = Object.hasOwn(effectivePayload, "redTextGate")
      ? (["ok", "game", "redTextGate"] as const)
      : undefined;
    effectivePayload = projectPayload(effectivePayload, {
      sectionsRaw: ctx.flags.section,
      fieldsRaw: ctx.flags.fields,
      envelopeKeys,
    });
    if (!ctx.flags.json) {
      const mdPayload =
        options?.sanitizeProjectedMarkdownPayload !== undefined
          ? options.sanitizeProjectedMarkdownPayload(effectivePayload, payload)
          : effectivePayload;
      effectiveMd = renderProjectedMarkdown(mdPayload, {
        sectionsRaw: ctx.flags.section,
        fieldsRaw: ctx.flags.fields,
      });
    }
  }

  if (ctx.flags.json || effectiveMd === undefined) {
    // `#TG-TS4` invariant #2: NEVER alter `--json` output with the text output safety valve.
    // Strictly silent on stderr in `--json` mode so PowerShell `2>&1 | ConvertFrom-Json` stays clean.
    const redacted = redactJsonValue(effectivePayload);
    const serialized = ctx.flags.compact
      ? JSON.stringify(redacted)
      : JSON.stringify(redacted, null, 2);
    const safeSerialized = redactSecrets(serialized);
    const refused = checkOutputBudget(ctx, safeSerialized, effectivePayload);
    if (refused !== null) {
      return refused;
    }
    writeFinalSinkText(ctx, safeSerialized);
    return EXIT_CODES.OK;
  }

  // `#TG-TS4` stateless high-water text safety valve (terminal stdout only; explicit `--out` or machine-payload commands bypass).
  // Append contextual CN glossary footer BEFORE `--max-output-bytes` so the budget checks exact written bytes.
  const withGlossary = maybeAppendGlossaryFooter(ctx, effectivePayload, effectiveMd);
  const safeMd = redactSecrets(withGlossary);
  const refused = checkOutputBudget(ctx, safeMd, effectivePayload);
  if (refused !== null) {
    return refused;
  }
  const bypassValve = !hasProjection && options?.bypassOutputValve === true;
  const outputText =
    hasExplicitOutPath(ctx) || bypassValve
      ? safeMd
      : applyTextOutputValve(safeMd, { isJson: false }).text;
  writeFinalSinkText(ctx, outputText);
  return EXIT_CODES.OK;
}

export function emitPlainText(ctx: CliCommandContext, text: string): number {
  const safeText = redactSecrets(text);
  const refused = checkOutputBudget(ctx, safeText);
  if (refused !== null) {
    return refused;
  }
  const outputText = hasExplicitOutPath(ctx)
    ? safeText
    : applyTextOutputValve(safeText, { isJson: false }).text;
  writeFinalSinkText(ctx, outputText);
  return EXIT_CODES.OK;
}

export function normalizeCliExitCode(rawCode: number): number {
  if (rawCode === 0) {
    return EXIT_CODES.OK;
  }
  if (rawCode === EXIT_CODES.RED_TEXT_GATE_REQUIRED) {
    return EXIT_CODES.RED_TEXT_GATE_REQUIRED;
  }
  if (rawCode >= EXIT_CODES.ENGINE_UNAVAILABLE) {
    return EXIT_CODES.ENGINE_UNAVAILABLE;
  }
  return EXIT_CODES.INVALID_ARGS;
}

/** PoE1 input names the PoE1 product (`details.otherProduct`), never a `pob` command. */
function withPoe1Product(envelope: CliErrorEnvelope): CliErrorEnvelope {
  if (envelope.details?.detectedGame !== "poe1") {
    return envelope;
  }
  return {
    ...envelope,
    details: {
      ...envelope.details,
      otherProduct: { name: POE1_PRODUCT, installUrl: POE1_INSTALL_URL },
    },
  };
}

/** The display language for a refusal; a broken runtime config must not hide the refusal itself. */
function humanLang(): string {
  try {
    return currentLang();
  } catch {
    return "en";
  }
}

function redactErrorEnvelope(envelope: CliErrorEnvelope): CliErrorEnvelope {
  const out: CliErrorEnvelope = {
    ok: false,
    game: envelope.game,
    errorKind: envelope.errorKind,
    code: envelope.code,
    error: redactSecrets(envelope.error),
  };
  if (envelope.hint !== undefined) {
    out.hint = redactSecrets(envelope.hint);
  }
  if (envelope.remediation !== undefined) {
    out.remediation = redactSecrets(envelope.remediation);
  }
  if (envelope.equivalentCommand !== undefined) {
    out.equivalentCommand = redactSecrets(envelope.equivalentCommand);
  }
  if (envelope.ruleId !== undefined) {
    out.ruleId = envelope.ruleId;
  }
  if (envelope.details !== undefined) {
    const redacted = redactJsonValue(envelope.details);
    if (isRecord(redacted)) {
      out.details = redacted;
    }
  }
  return out;
}

export function emitCliError(err: unknown, ctx: Pick<CliCommandContext, "flags" | "io">): number {
  const appErr = toAppError(err);
  const exitCode = normalizeCliExitCode(appErr.exitCode);
  const envelope = withPoe1Product(redactErrorEnvelope(appErr.toCliErrorEnvelope()));

  if (ctx.flags.json) {
    const serialized = ctx.flags.compact
      ? JSON.stringify(envelope)
      : JSON.stringify(envelope, null, 2);
    ctx.io.stdout(`${serialized}\n`);
    return exitCode;
  }

  // Some messages already open with their own code (the JSON `error` field carries it too).
  const codeTag = `[${envelope.code}]`;
  const lines = [
    envelope.error.startsWith(codeTag) ? envelope.error : `${codeTag} ${envelope.error}`,
  ];
  if (envelope.hint !== undefined && envelope.hint.length > 0) {
    lines.push(`Hint: ${envelope.hint}`);
  }
  if (envelope.details?.otherProduct !== undefined) {
    lines.push(poe1Redirect(humanLang()));
  }
  ctx.io.stderr(`${lines.join("\n")}\n`);
  return exitCode;
}
