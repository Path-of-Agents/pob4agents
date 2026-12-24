// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES } from "@pob4agents/core";
import type { GlobalCliFlags } from "./types.js";

const FORBIDDEN_SECRET_FLAGS: ReadonlySet<string> = new Set([
  "--cookie",
  "--poesessid",
  "--cn-poesessid",
  "--session-cookie",
]);

export const SUBCOMMANDS_OWNING_SHORT_Q: ReadonlySet<string> = new Set([
  "ground",
  "data translate",
]);

function commandOwnsShortQ(rest: readonly string[]): boolean {
  const first = rest[0];
  if (first === undefined) return false;
  if (SUBCOMMANDS_OWNING_SHORT_Q.has(first)) return true;
  const second = rest[1];
  return second !== undefined && SUBCOMMANDS_OWNING_SHORT_Q.has(`${first} ${second}`);
}

export interface ParsedGlobalArgs {
  readonly flags: GlobalCliFlags;
  readonly command: string | undefined;
  readonly subArgs: readonly string[];
}

export function assertAllowedFlag(token: string): void {
  const eqIdx = token.indexOf("=");
  const flagName = (eqIdx >= 0 ? token.slice(0, eqIdx) : token).toLowerCase();
  if (FORBIDDEN_SECRET_FLAGS.has(flagName)) {
    throw new AppError(
      "POE2-COOKIE-LEAK-BLOCK",
      "SecurityBlock",
      `Passing session cookies via CLI option '${flagName}' is forbidden. Use environment variables (POB2_POESESSID / POB2_CN_POESESSID) instead.`,
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Never pass cookies in argv or shell history; configure POB2_POESESSID or POB2_CN_POESESSID in the environment.",
      },
    );
  }
  if (flagName === "--status") {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Option '--status' is forbidden: PoE2 Trade2 queries hard-lock status.option='securable' (Instant Buyout only).",
      {
        exitCode: EXIT_CODES.INVALID_ARGS,
        hint: "Remove '--status'; in-person trade modes are permanently disabled.",
      },
    );
  }
}

export function readNextValue(
  argv: readonly string[],
  index: number,
  flag: string,
  hint?: string,
): string {
  const val = argv[index + 1];
  if (val === undefined) {
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", `Option '${flag}' requires a value.`, {
      exitCode: EXIT_CODES.INVALID_ARGS,
      ...(hint !== undefined ? { hint } : {}),
    });
  }
  return val;
}

export function parseGlobalArgs(argv: readonly string[]): ParsedGlobalArgs {
  let json = false;
  let compact = false;
  let fields: string | undefined;
  let section: string | undefined;
  let outPath: string | undefined;
  let maxOutputBytes: number | undefined;
  let redTextAck: string | undefined;
  let autonomous = false;
  let offline = false;
  let quiet = false;
  let help = false;
  let version = false;

  const rest: string[] = [];
  let afterDoubleDash = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === undefined) {
      continue;
    }
    if (afterDoubleDash) {
      rest.push(token);
      continue;
    }
    if (token === "--") {
      afterDoubleDash = true;
      rest.push(token);
      continue;
    }

    assertAllowedFlag(token);

    if (token === "--json") {
      const next = argv[i + 1];
      if (
        rest[0] === "cookbook" &&
        rest[1] === "draft" &&
        next !== undefined &&
        (next === "-" || next.startsWith("@"))
      ) {
        rest.push("--input", next);
        i += 1;
        continue;
      }
      json = true;
      continue;
    }
    if (rest[0] === "cookbook" && rest[1] === "draft" && token.startsWith("--json=")) {
      rest.push("--input", token.slice("--json=".length));
      continue;
    }
    if (token === "--compact") {
      compact = true;
      continue;
    }
    if (token === "--offline") {
      offline = true;
      continue;
    }
    if (token === "--autonomous") {
      autonomous = true;
      continue;
    }
    if (token === "--quiet" || (token === "-q" && !commandOwnsShortQ(rest))) {
      quiet = true;
      continue;
    }
    if (token === "--help" || token === "-h") {
      help = true;
      continue;
    }
    if (token === "--version" || token === "-V" || token === "-v") {
      version = true;
      continue;
    }
    if (token === "--fields" || token.startsWith("--fields=")) {
      fields =
        token === "--fields" ? readNextValue(argv, i, "--fields") : token.slice("--fields=".length);
      if (token === "--fields") {
        i += 1;
      }
      continue;
    }
    if (token === "--section" || token.startsWith("--section=")) {
      section =
        token === "--section"
          ? readNextValue(argv, i, "--section")
          : token.slice("--section=".length);
      if (token === "--section") {
        i += 1;
      }
      continue;
    }
    if (token === "--out" || token === "-o" || token.startsWith("--out=")) {
      outPath = token.startsWith("--out=")
        ? token.slice("--out=".length)
        : readNextValue(argv, i, token);
      if (!token.startsWith("--out=")) {
        i += 1;
      }
      continue;
    }
    if (token === "--red-text-ack" || token.startsWith("--red-text-ack=")) {
      const rawAck =
        token === "--red-text-ack"
          ? readNextValue(argv, i, "--red-text-ack")
          : token.slice("--red-text-ack=".length);
      if (token === "--red-text-ack") {
        i += 1;
      }
      const trimmedAck = rawAck.trim();
      if (trimmedAck.length === 0) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          "Option '--red-text-ack' requires a non-empty gateKey.",
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      redTextAck = trimmedAck;
      continue;
    }
    if (token === "--max-output-bytes" || token.startsWith("--max-output-bytes=")) {
      const rawBudget =
        token === "--max-output-bytes"
          ? readNextValue(argv, i, "--max-output-bytes")
          : token.slice("--max-output-bytes=".length);
      if (token === "--max-output-bytes") {
        i += 1;
      }
      const trimmedBudget = rawBudget.trim();
      const parsedBudget = Number(trimmedBudget);
      if (!/^\d+$/.test(trimmedBudget) || !Number.isSafeInteger(parsedBudget) || parsedBudget < 1) {
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          "Option '--max-output-bytes' requires a positive integer byte count.",
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      maxOutputBytes = parsedBudget;
      continue;
    }
    rest.push(token);
  }

  let command: string | undefined;
  let subArgs: readonly string[] = rest;
  const first = rest[0];
  if (first !== undefined && !first.startsWith("-")) {
    command = first;
    subArgs = rest.slice(1);
  }

  return {
    flags: {
      json,
      compact,
      fields,
      section,
      outPath,
      redTextAck,
      maxOutputBytes,
      autonomous,
      offline,
      quiet,
      help,
      version,
    },
    command,
    subArgs,
  };
}
