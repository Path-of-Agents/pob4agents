// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, ownValue, POB2_ENV_KEYS } from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import {
  assertAllowedFlag,
  type ParsedGlobalArgs,
  parseGlobalArgs,
  readNextValue,
  SUBCOMMANDS_OWNING_SHORT_Q,
} from "./global_args.js";

export { type ParsedGlobalArgs, parseGlobalArgs };

export interface FlagSchemaSpec {
  readonly booleans?: readonly string[];
  readonly strings?: readonly string[];
  readonly multiples?: readonly string[];
  readonly aliases?: Readonly<Record<string, string>>;
  readonly flagSuggestions?: Readonly<Record<string, string>>;
  /**
   * How many positional arguments the command reads (`Infinity` for a free-text query).
   * Extras fail instead of being silently ignored; the default is none.
   */
  readonly positionals?: number;
}

export interface ParsedSubFlags {
  readonly booleans: ReadonlyMap<string, boolean>;
  readonly strings: ReadonlyMap<string, string>;
  readonly multiples: ReadonlyMap<string, readonly string[]>;
  readonly positionals: readonly string[];
}

export function parseSubFlags(
  args: readonly string[],
  spec: FlagSchemaSpec,
  commandLabel: string,
): ParsedSubFlags {
  const boolSet = new Set(spec.booleans ?? []);
  const strSet = new Set(spec.strings ?? []);
  const multiSet = new Set(spec.multiples ?? []);
  const aliases = spec.aliases ?? {};

  const booleans = new Map<string, boolean>();
  const strings = new Map<string, string>();
  const multiples = new Map<string, string[]>();
  const positionals: string[] = [];

  let afterDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === undefined) {
      continue;
    }
    if (afterDoubleDash) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    assertAllowedFlag(token);

    const eqIdx = token.indexOf("=");
    const rawKey = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
    const inlineVal = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;
    const canon = ownValue(aliases, rawKey) ?? rawKey;

    if (boolSet.has(canon)) {
      if (inlineVal !== undefined) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Flag '${rawKey}' on '${commandLabel}' does not accept a value.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      booleans.set(canon, true);
      continue;
    }

    if (strSet.has(canon) || multiSet.has(canon)) {
      const missingValueHint =
        rawKey === "-q" && SUBCOMMANDS_OWNING_SHORT_Q.has(commandLabel)
          ? `On '${commandLabel}', '-q' is shorthand for '--query <term>'; for quiet output use '--quiet' or place '-q' before '${commandLabel.split(" ")[0] ?? commandLabel}'.`
          : undefined;
      const value =
        inlineVal !== undefined ? inlineVal : readNextValue(args, i, rawKey, missingValueHint);
      if (inlineVal === undefined) {
        i += 1;
      }
      if (multiSet.has(canon)) {
        const list = multiples.get(canon) ?? [];
        list.push(value);
        multiples.set(canon, list);
      } else {
        strings.set(canon, value);
      }
      continue;
    }

    const suggestion =
      (spec.flagSuggestions ? ownValue(spec.flagSuggestions, rawKey) : undefined) ??
      (rawKey === "-q"
        ? "For quiet output, use '--quiet' (or place '-q' before the command); '-q' is only a query shorthand on 'ground' and 'data <subcommand>'."
        : undefined);
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      suggestion !== undefined
        ? `Unknown option '${echoArg(rawKey)}' for '${commandLabel}'. ${suggestion}`
        : `Unknown option '${echoArg(rawKey)}' for '${commandLabel}'.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: suggestion ?? `Run 'pob2 help ${commandLabel}' to see supported flags.`,
      },
    );
  }

  const maxPositionals = spec.positionals ?? 0;
  if (positionals.length > maxPositionals) {
    const allowed =
      maxPositionals === 0
        ? "takes no positional arguments"
        : `takes at most ${maxPositionals} positional argument${maxPositionals === 1 ? "" : "s"}`;
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `'${commandLabel}' ${allowed}; got: ${positionals.map(echoArg).join(" ")}`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: `Run 'pob2 help ${commandLabel}' to see its usage; values go after their flag.`,
      },
    );
  }

  return { booleans, strings, multiples, positionals };
}

export function requireNonBlankFlag(raw: string | undefined, flagName: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' requires a non-empty value.`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return trimmed;
}

export function parseIntFlag(
  raw: string | undefined,
  flagName: string,
  opts?: { readonly min?: number; readonly max?: number; readonly fallback?: number },
): number | undefined {
  if (raw === undefined) {
    return opts?.fallback;
  }
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' requires an integer value (got '${echoArg(raw)}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const val = Number.parseInt(trimmed, 10);
  if (opts?.min !== undefined && val < opts.min) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' must be >= ${opts.min} (got ${val}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (opts?.max !== undefined && val > opts.max) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' must be <= ${opts.max} (got ${val}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return val;
}

export function parseFloatFlag(
  raw: string | undefined,
  flagName: string,
  opts?: { readonly min?: number; readonly fallback?: number },
): number | undefined {
  if (raw === undefined) {
    return opts?.fallback;
  }
  const val = Number(raw.trim());
  if (!Number.isFinite(val)) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' requires a finite numeric value (got '${echoArg(raw)}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  if (opts?.min !== undefined && val < opts.min) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' must be >= ${opts.min} (got ${val}).`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  return val;
}

/**
 * Resolve daemon target build slot:
 * explicit `--target` / `--slot` flag -> `POB2_SLOT` env var -> default `"main"`.
 */
export function resolveTargetSlot(
  explicitSlot: string | undefined,
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): string {
  if (explicitSlot !== undefined && explicitSlot.trim().length > 0) {
    return normalizeSlotName(explicitSlot);
  }
  const envSlot = env[POB2_ENV_KEYS.SLOT];
  if (envSlot !== undefined && envSlot.trim().length > 0) {
    return normalizeSlotName(envSlot);
  }
  return normalizeSlotName(undefined);
}
