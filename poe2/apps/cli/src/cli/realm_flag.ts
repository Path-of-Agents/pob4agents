// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, parseCsvTokens } from "@pob4agents/core";
import type { Trade2Realm } from "@pob4agents/schema";

export function parseTrade2RealmFlag(raw: string | undefined): Trade2Realm {
  const low = (raw ?? "intl").trim().toLowerCase();
  if (low === "intl" || low === "tw" || low === "cn") {
    return low;
  }
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unsupported --realm '${echoArg(raw ?? "")}' (expected intl|tw|cn).`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

export function parsePositiveIntCsv(raw: string | undefined, flagName: string): number[] {
  if (raw === undefined) {
    return [];
  }
  const tokens = parseCsvTokens(raw);
  if (tokens.length === 0) {
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      `Option '${flagName}' expects at least one positive integer node ID (got '${echoArg(raw)}').`,
      { exitCode: EXIT_CODES.INVALID_ARGS },
    );
  }
  const out: number[] = [];
  for (const tok of tokens) {
    if (!/^[1-9]\d*$/.test(tok)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '${flagName}' expects comma-separated positive integer node IDs (invalid token '${echoArg(tok)}').`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const parsed = Number.parseInt(tok, 10);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Option '${flagName}' node ID '${echoArg(tok)}' exceeds safe integer range.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    out.push(parsed);
  }
  return out;
}
