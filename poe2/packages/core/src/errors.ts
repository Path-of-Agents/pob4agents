// SPDX-License-Identifier: GPL-3.0-only
import type {
  CliErrorEnvelope,
  EnvelopeMeta,
  ErrorCategory,
  ErrorCode,
  ErrorDetail,
  ErrorEnvelope,
} from "@pob4agents/schema";
import { ERROR_CODES, GAME_ID, SCHEMA_VERSION } from "@pob4agents/schema/constants";
import { redactSecrets } from "./io/redact.js";
import { echoPath } from "./text.js";

export const EXIT_CODES = {
  OK: 0,
  INVALID_ARGS: 1,
  VERIFICATION_FAILED: 1,
  USAGE: 2,
  RED_TEXT_GATE_REQUIRED: 2,
  ENGINE_UNAVAILABLE: 5,
  INTERNAL: 10,
} as const;

/**
 * Resolve a schema ErrorCode dynamically from `ERROR_CODES` without unsafe `as` casts.
 * Compiles cleanly before new error codes land in `@pob4agents/schema` and emits them
 * automatically as soon as they are present in `ERROR_CODES`.
 */
export function resolveSchemaErrorCode(preferred: string, fallback: ErrorCode): ErrorCode {
  for (const code of ERROR_CODES) {
    const candidate: string = code;
    if (candidate === preferred) {
      return code;
    }
  }
  return fallback;
}

export interface AppErrorOptions {
  readonly exitCode?: number;
  readonly hint?: string;
  readonly remediation?: string;
  readonly equivalentCommand?: string;
  readonly ruleId?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly category: ErrorCategory;
  readonly exitCode: number;
  readonly hint: string | undefined;
  readonly remediation: string | undefined;
  readonly equivalentCommand: string | undefined;
  readonly ruleId: string | undefined;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    code: ErrorCode,
    category: ErrorCategory,
    message: string,
    options: AppErrorOptions = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.category = category;
    this.exitCode = options.exitCode ?? EXIT_CODES.INVALID_ARGS;
    this.hint = options.hint;
    this.remediation = options.remediation;
    this.equivalentCommand = options.equivalentCommand;
    this.ruleId = options.ruleId;
    this.details = options.details;
  }

  toErrorDetail(): ErrorDetail {
    const detail: ErrorDetail = {
      code: this.code,
      category: this.category,
      message: this.message,
      exitCode: this.exitCode,
    };
    if (this.hint !== undefined) {
      detail.hint = this.hint;
    }
    if (this.details !== undefined) {
      detail.details = { ...this.details };
    }
    return detail;
  }

  toErrorEnvelope(command: string, durationMs?: number): ErrorEnvelope {
    const meta: EnvelopeMeta = {
      schemaVersion: SCHEMA_VERSION,
      tool: "pob2",
      command,
    };
    if (durationMs !== undefined) {
      meta.durationMs = durationMs;
    }
    return {
      ok: false,
      error: this.toErrorDetail(),
      meta,
    };
  }

  toCliErrorEnvelope(): CliErrorEnvelope {
    const out: CliErrorEnvelope = {
      ok: false,
      game: GAME_ID,
      errorKind: this.category,
      code: this.code,
      error: this.message,
    };
    if (this.hint !== undefined) {
      out.hint = this.hint;
    }
    if (this.remediation !== undefined) {
      out.remediation = this.remediation;
    }
    if (this.equivalentCommand !== undefined) {
      out.equivalentCommand = this.equivalentCommand;
    }
    if (this.ruleId !== undefined) {
      out.ruleId = this.ruleId;
    }
    if (this.details !== undefined) {
      out.details = { ...this.details };
    }
    return out;
  }
}

// The one place pob2 names the PoE1 product: a refusal points at its install page, never at its commands.
export const POE1_PRODUCT = "pob4agents";
export const POE1_INSTALL_URL = "https://github.com/Path-of-Agents/pob4agents/tree/main/poe1";

/** The refusal line for PoE1 input, in `lang` (`en`, `zh-CN`, `zh-TW`; anything else is English). */
export function poe1Redirect(lang = "en"): string {
  switch (lang) {
    case "zh-CN":
      return `这是《流放之路》1 (Path of Exile 1) 的内容。pob2 只支持《流放之路2》。如需 PoE1，请安装 ${POE1_PRODUCT}（pob）：${POE1_INSTALL_URL}`;
    case "zh-TW":
      return `這是《流亡黯道》1 (Path of Exile 1) 的內容。pob2 只支援《流亡黯道2》。如需 PoE1，請安裝 ${POE1_PRODUCT}（pob）：${POE1_INSTALL_URL}`;
    default:
      return `This is Path of Exile 1 input. pob2 supports Path of Exile 2 only. For Path of Exile 1, install ${POE1_PRODUCT} (pob): ${POE1_INSTALL_URL}`;
  }
}

export interface CrossGameErrorParams {
  readonly game?: "poe2" | "poe1";
  readonly detectedGame?: "poe1" | "poe2";
  readonly trigger: string;
  readonly error: string;
  readonly remediation: string;
  readonly equivalentCommand?: string | undefined;
  readonly ruleId?: string | undefined;
}

export class CrossGameError extends AppError {
  readonly game: "poe2" | "poe1";
  readonly detectedGame: "poe1" | "poe2";
  readonly trigger: string;

  constructor(params: CrossGameErrorParams) {
    const game = params.game ?? GAME_ID;
    const detectedGame = params.detectedGame ?? (game === "poe2" ? "poe1" : "poe2");
    const cliName = game === "poe2" ? "pob2" : "pob";
    const safeTrigger = redactSecrets(params.trigger);
    const safeError = redactSecrets(params.error);
    const safeEquivalent =
      params.equivalentCommand !== undefined ? redactSecrets(params.equivalentCommand) : undefined;
    const message = `[${game.toUpperCase()}-CROSS-GAME-BLOCK] Detected ${detectedGame.toUpperCase()} input in '${cliName}' (trigger: ${safeTrigger}): ${safeError}`;
    super("POE2-CROSS-GAME-BLOCK", "CrossGameBlock", message, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: params.remediation,
      remediation: params.remediation,
      ...(safeEquivalent !== undefined ? { equivalentCommand: safeEquivalent } : {}),
      ...(params.ruleId !== undefined ? { ruleId: params.ruleId } : {}),
      details: {
        detectedGame,
        trigger: safeTrigger,
      },
    });
    this.name = "CrossGameError";
    this.game = game;
    this.detectedGame = detectedGame;
    this.trigger = safeTrigger;
  }
}

export interface LegacyPatchErrorParams {
  readonly trigger: string;
  readonly patchVersion: string;
  readonly error: string;
  readonly remediation: string;
  readonly equivalentCommand?: string | undefined;
  readonly ruleId?: string | undefined;
}

export class LegacyPatchError extends AppError {
  readonly trigger: string;
  readonly patchVersion: string;

  constructor(params: LegacyPatchErrorParams) {
    const message = `[POE2-PATCH-BLOCK] Removed in PoE2 ${params.patchVersion} (trigger: ${params.trigger}): ${params.error}`;
    super("POE2-LEGACY-PATCH-BLOCK", "LegacyPatchTrap", message, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      hint: params.remediation,
      remediation: params.remediation,
      ...(params.equivalentCommand !== undefined
        ? { equivalentCommand: params.equivalentCommand }
        : {}),
      ...(params.ruleId !== undefined ? { ruleId: params.ruleId } : {}),
      details: {
        patchVersion: params.patchVersion,
        trigger: params.trigger,
      },
    });
    this.name = "LegacyPatchError";
    this.trigger = params.trigger;
    this.patchVersion = params.patchVersion;
  }
}

/**
 * The message of `err`. A Node system error (ENAMETOOLONG, ENOENT...) repeats its path, which
 * may be a pasted build passed where a path goes, so each one is bounded by echoPath.
 */
export function boundedErrorMessage(err: unknown): string {
  let message = err instanceof Error ? err.message : String(err);
  for (const key of ["path", "dest"] as const) {
    const value: unknown = err instanceof Error ? Reflect.get(err, key) : undefined;
    if (typeof value === "string" && value.length > 0) {
      message = message.replaceAll(value, echoPath(value));
    }
  }
  return message;
}

export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }
  const message = boundedErrorMessage(err);
  return new AppError("POE2-INTERNAL-ERROR", "InternalError", message, {
    exitCode: EXIT_CODES.INTERNAL,
    cause: err,
  });
}
